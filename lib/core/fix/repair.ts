import { forgeFor } from "@/lib/core/forge"
import { fixRunSettled } from "@/lib/core/review/hooks"
import { HELD_BY, waitsForAny } from "@/lib/core/issues/held"
import { withIssueLock } from "@/lib/core/issues/lock"
import { stillHeld } from "@/lib/core/review/hold"
import { askToTryAgain, lastFix } from "@/lib/core/review/try-again"
import { issueStates } from "@/lib/core/state/read"
import type { Db } from "@/lib/db"
import type { FixRun, FixState, Prisma } from "@/lib/generated/prisma/client"

import { answered } from "./answered"
import { endRuns } from "./end"
import { liveRun } from "./live"
import { queueFixRun } from "./queue"
import { questionSettled } from "./comments"
import { settle } from "./settle"
import { FINAL_STATES, UNFINISHED_STATES } from "./states"
import { move } from "./store"

/**
 * Once a minute: an issue's stored status follows its runs again, whatever
 * failed on the way, and what the fixer waited for sends it on. Each issue is
 * on its own, so one that fails stops no other.
 */

/** Its status is written a moment after its run's. */
const SETTLED_MS = 2 * 60_000
const LOOK_EVERY_MS = 10 * 60_000
const BRANCHES_MAX = 20
const OVER: FixState[] = FINAL_STATES.filter(
  (state) => state !== "pr_for_human",
)

async function each<T extends { id: string }>(
  what: string,
  rows: T[],
  work: (row: T) => Promise<unknown>,
) {
  for (const row of rows) {
    try {
      await work(row)
    } catch (error) {
      console.error(
        `[fix] ${what} failed`,
        error instanceof Error ? error.name : "error",
      )
    }
  }
}

/** Its last run is over, and the issue still says that a fix runs. */
async function unsettled(db: Db, now: Date) {
  const rows = await db.issue.findMany({
    where: {
      status: "fix_running",
      updatedAt: { lt: new Date(now.getTime() - SETTLED_MS) },
      fixRuns: {
        none: { reproduceOnly: false, state: { in: UNFINISHED_STATES } },
      },
    },
    select: { id: true },
  })
  await each("settling again", rows, async ({ id }) => {
    const run = await lastFix(db, id)
    if (run && OVER.includes(run.state)) await fixRunSettled(db, run.id)
    else if (!run) {
      await withIssueLock(id, () => askToTryAgain(db, id, null, now))
    }
  })
}

/** Runs that ask, and whose issue does not show it. */
async function unasked(db: Db) {
  const runs = await db.fixRun.findMany({
    where: {
      state: "paused",
      reproduceOnly: false,
      issue: {
        status: { in: ["fix_running", "open"] },
        verdicts: { none: { state: "awaiting_review" } },
      },
    },
    select: { id: true },
  })
  await each("asking again", runs, ({ id }) => fixRunSettled(db, id))
}

const UNSAID = {
  status: "waiting_review",
  appUndecided: false,
  verdicts: { none: { state: "awaiting_review" } },
  fixRuns: { some: { reproduceOnly: false } },
} satisfies Prisma.IssueWhereInput

/** They wait for a person's answer, and nothing says to what. */
async function unsaid(db: Db, now: Date) {
  const rows = await db.issue.findMany({
    where: UNSAID,
    select: { id: true },
  })
  await each("saying what is asked", rows, async ({ id }) => {
    const over = await withIssueLock(id, async () => {
      const waits = await db.issue.count({ where: { id, ...UNSAID } })
      if (waits === 0) return null
      const run = (await liveRun(db, id)) ?? (await lastFix(db, id))!
      if (run.state === "merged") {
        await askToTryAgain(db, id, run, now)
        return null
      }
      // The fixer's again, and what its run ended with is settled anew.
      await db.issue.update({
        where: { id },
        data: { status: "fix_running" },
      })
      return run.state === "paused" || OVER.includes(run.state) ? run : null
    })
    if (over) await fixRunSettled(db, over.id)
  })
}

/** Closed in whatever way: nothing goes on for it. */
async function closed(db: Db, now: Date) {
  const runs = await db.fixRun.findMany({
    where: {
      reproduceOnly: false,
      state: {
        in: UNFINISHED_STATES.filter(
          (state) => state !== "pr_open" && state !== "pr_for_human",
        ),
      },
      issue: { status: "closed", mainBranch: false },
    },
    distinct: ["issueId"],
    select: { id: true, issueId: true },
  })
  await each("ending runs", runs, ({ issueId }) => endRuns(db, issueId, now))
}

/** Open, and nobody's: the fix ended before there was a question about that. */
async function ownerless(db: Db, now: Date) {
  const orgs = await db.issue.findMany({
    where: { status: "open", fixRuns: { some: { reproduceOnly: false } } },
    distinct: ["orgId"],
    select: { id: true, orgId: true },
  })
  await each("asking to try again", orgs, async ({ orgId }) => {
    const states = await issueStates(
      db,
      orgId,
      {
        status: "open",
        mainBranch: false,
        updatedAt: { lt: new Date(now.getTime() - SETTLED_MS) },
        fixRuns: { some: { reproduceOnly: false } },
      },
      now,
    )
    for (const [id, { state }] of states) {
      if (state !== "needs_you") continue
      await withIssueLock(id, async () => {
        const issue = await db.issue.findUnique({ where: { id } })
        if (issue?.status !== "open" || issue.heldAt) return
        // Its pull request waits: that is the question.
        if (await liveRun(db, id)) {
          await db.issue.update({
            where: { id },
            data: { status: "fix_running" },
          })
          return
        }
        await askToTryAgain(db, id, await lastFix(db, id), now)
      })
    }
  })
}

/**
 * The fixer goes on by itself: the reporter answered, or the issue or pull
 * request it was to wait for is over. Triage does the same for what is still its own.
 */
async function goesOn(db: Db, now: Date) {
  const rows = await db.issue.findMany({
    where: { status: "open", fixerSince: { not: null }, heldAt: null },
    select: {
      id: true,
      answeredAt: true,
      verdicts: {
        where: { state: { not: "replaced" } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 1,
        select: { kind: true, createdAt: true, ...HELD_BY },
      },
    },
  })
  await each("going on", rows, async ({ id, answeredAt, verdicts }) => {
    const [latest] = verdicts
    const by = latest?.kind === "hold" && waitsForAny(latest) ? latest : null
    const over = by && !(await stillHeld(db, id, by))
    const live = await liveRun(db, id)
    const last = live ?? (await lastFix(db, id))
    const said =
      answeredAt && (!last?.finishedAt || answeredAt > last.finishedAt)
    if (!last || !(over || (said && !by))) return
    await withIssueLock(id, async () => {
      const issue = await db.issue.findUnique({ where: { id } })
      if (issue?.status !== "open" || issue.heldAt) return
      // It ended before the issue was opened again: a person says fix anew.
      if (
        !live &&
        !issue.mainBranch &&
        issue.openedAt &&
        last.finishedAt &&
        last.finishedAt <= issue.openedAt
      ) {
        return askToTryAgain(db, id, last, now, true)
      }
      if (said) await answered(db, last, now)
      const queued = await queueFixRun(db, {
        issueId: id,
        repoId: last.repoId,
        // One that asked keeps what it was decided with.
        verdictId: live ? null : last.verdictId,
        goOn: true,
      })
      if (queued.ok) return questionSettled(db, id)
      await askToTryAgain(db, id, last, now)
    })
  })
}

/**
 * A person merged the branch of a run that opened no pull request. Only an
 * issue's newest run says that it is solved, and only with a branch that was
 * merged since the issue was last opened. `updatedAt` of such a run is when its
 * branch was last known not to be merged.
 */
async function mergedBranches(db: Db, now: Date) {
  const issues = await db.issue.findMany({
    where: {
      status: { not: "closed" },
      fixRuns: { some: { state: "branch_only", reproduceOnly: false } },
    },
    select: {
      openedAt: true,
      fixRuns: {
        where: { reproduceOnly: false },
        orderBy: { number: "desc" },
        take: 1,
      },
    },
  })
  const due = issues
    .flatMap(({ openedAt, fixRuns: [run] }) =>
      run?.state === "branch_only" &&
      run.branch !== null &&
      now.getTime() - run.updatedAt.getTime() >= LOOK_EVERY_MS
        ? [{ id: run.id, run, openedAt }]
        : [],
    )
    .sort((a, b) => a.run.updatedAt.getTime() - b.run.updatedAt.getTime())
    .slice(0, BRANCHES_MAX)
  await each("looking at a branch", due, async ({ run, openedAt }) => {
    const how = await mergedAs(db, run)
    const since = !openedAt || run.updatedAt >= openedAt
    if (how === "unknown") {
      // Else "not merged when it was opened" would be what nobody has seen.
      if (since) await lookedAt(db, run, now)
      return
    }
    if (how === null) return lookedAt(db, run, now)
    const merged = await withIssueLock(run.issueId, async () => {
      // A newer one can have begun, or the issue was closed meanwhile.
      const issue = await db.issue.findUnique({ where: { id: run.issueId } })
      const newest = await lastFix(db, run.issueId)
      if (issue?.status === "closed" || newest?.id !== run.id) return null
      if (issue?.openedAt?.getTime() !== openedAt?.getTime()) return null
      return move(
        db,
        run,
        { state: "merged", outcome: "Branch merged", ...how },
        now,
        "Merged",
        run.branch!,
      )
    })
    // Merged before that did not solve it: the issue stays as it is.
    if (merged && since) await settle(db, merged)
  })
}

const lookedAt = (db: Db, run: FixRun, now: Date) =>
  db.fixRun.updateMany({
    where: { id: run.id, state: "branch_only" },
    data: { updatedAt: now },
  })

/** Null: it is not merged, as far as can be seen. */
async function mergedAs(
  db: Db,
  run: FixRun,
): Promise<{ prNumber?: number; prUrl?: string } | "unknown" | null> {
  const linked = await forgeFor(db, run.repoId)
  if (!linked.ok) return "unknown"
  const { forge, repo } = linked
  const branch = run.branch!
  const found = await forge.findPullRequest(repo, branch)
  if (!found.ok) return "unknown"
  if (found.pullRequest?.merged) {
    return { prNumber: found.pullRequest.number, prUrl: found.pullRequest.url }
  }
  // Merged by hand: all of it is in the base branch. Without the commit it was
  // pushed with, an empty branch would say the same.
  const head = run.headSha
  if (!head) return null
  const left = await forge.compare(repo, run.baseBranch, head)
  if (!left.ok) {
    return left.code === "UNAVAILABLE" || left.code === "RATE_LIMITED"
      ? "unknown"
      : null
  }
  return left.files.length === 0 ? {} : null
}

/**
 * What goes on by itself does so before anybody is asked: else a wait that is
 * over, or an answer that came while no tick ran, would become a question.
 */
export async function repairIssues(db: Db, now: Date): Promise<void> {
  await unsettled(db, now)
  await closed(db, now)
  await mergedBranches(db, now)
  await goesOn(db, now)
  await unsaid(db, now)
  await unasked(db)
  await ownerless(db, now)
}
