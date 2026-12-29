import { forgeFor } from "@/lib/core/forge"
import { fixRunSettled } from "@/lib/core/review/hooks"
import { withIssueLock } from "@/lib/core/issues/lock"
import { stillWaits } from "@/lib/core/review/hold"
import { askToTryAgain, lastFix } from "@/lib/core/review/try-again"
import { issueStates } from "@/lib/core/state/read"
import type { Db } from "@/lib/db"
import type { FixRun, FixState } from "@/lib/generated/prisma/client"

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
 * The fixer goes on by itself: the reporter answered, or the issue it was to
 * wait for is over. Triage does the same for what is still its own.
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
        select: { kind: true, waitsForId: true, createdAt: true },
      },
    },
  })
  await each("going on", rows, async ({ id, answeredAt, verdicts }) => {
    const [latest] = verdicts
    const waitsForId = latest?.kind === "hold" ? latest.waitsForId : null
    const over = waitsForId && !(await stillWaits(db, id, waitsForId))
    const live = await liveRun(db, id)
    const last = live ?? (await lastFix(db, id))
    const said =
      answeredAt && (!last?.finishedAt || answeredAt > last.finishedAt)
    if (!last || !(over || (said && !waitsForId))) return
    await withIssueLock(id, async () => {
      const issue = await db.issue.findUnique({ where: { id } })
      if (issue?.status !== "open" || issue.heldAt) return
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

/** A person merged the branch of a run that opened no pull request. */
async function mergedBranches(db: Db, now: Date) {
  const runs = await db.fixRun.findMany({
    where: {
      state: "branch_only",
      branch: { not: null },
      reproduceOnly: false,
      issue: { status: { not: "closed" } },
      updatedAt: { lte: new Date(now.getTime() - LOOK_EVERY_MS) },
    },
    orderBy: { updatedAt: "asc" },
    take: 20,
  })
  await each("looking at a branch", runs, async (run) => {
    const how = await mergedAs(db, run)
    if (!how) {
      // Looked at: not again for a while.
      await db.fixRun.updateMany({
        where: { id: run.id, state: "branch_only" },
        data: { updatedAt: now },
      })
      return
    }
    const merged = await move(
      db,
      run,
      { state: "merged", outcome: "Branch merged", ...how },
      now,
      "Merged",
      run.branch!,
    )
    if (merged) await settle(db, merged)
  })
}

async function mergedAs(
  db: Db,
  run: FixRun,
): Promise<{ prNumber?: number; prUrl?: string } | null> {
  const linked = await forgeFor(db, run.repoId)
  if (!linked.ok) return null
  const { forge, repo } = linked
  const branch = run.branch!
  const found = await forge.findPullRequest(repo, branch)
  if (found.ok && found.pullRequest?.merged) {
    return { prNumber: found.pullRequest.number, prUrl: found.pullRequest.url }
  }
  // Merged by hand: all of it is in the base branch. Without the commit it was
  // pushed with, an empty branch would say the same.
  const head = run.headSha
  if (!head) return null
  const left = await forge.compare(repo, run.baseBranch, head)
  const had = left.ok && left.files.length === 0
  return had ? {} : null
}

export async function repairIssues(db: Db, now: Date): Promise<void> {
  await unsettled(db, now)
  await unasked(db)
  await closed(db, now)
  await mergedBranches(db, now)
  await ownerless(db, now)
  await goesOn(db, now)
}
