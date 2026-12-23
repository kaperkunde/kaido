import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { oneLine } from "@/lib/core/fix/claude-sessions"
import { getFixer } from "@/lib/core/fix/fixer"
import { CI_SETTLE_MS } from "@/lib/core/fix/machine"
import { wakeRepo } from "@/lib/core/fix/queue"
import type { Db } from "@/lib/db"
import type { PullRun, PullRunState } from "@/lib/generated/prisma/client"
import { MERGE, PULL_RUN, PULLS } from "@/lib/strings/pulls"

import { sharedHead } from "./care"
import { fixClaim } from "./claims"
import { checksBefore, finishMerge, look } from "./run"
import { activeKey, isOver, movePull } from "./store"

/**
 * A person presses Merge. What they approve is the head commit they saw, and
 * whatever the fixer adds to it to get it green: anything else drops the merge.
 * Without a press Kaido merges only by a verdict, where an admin turned that on
 * (./judge).
 */

export type MergeInput = {
  orgId: string
  repoId: string
  number: number
  /** The head commit and base branch the person saw. */
  head: string
  base: string
  /** The person was told that the fixer may work first, and then it merges. */
  fix: boolean
  /** The person was told that there are no checks. */
  acceptNoChecks: boolean
  /** Checks that never ran, which the person was told and merges without. */
  acceptMissing?: string[]
  by: string
  mcp: boolean
  now: Date
}

export type Merge = { runId: string; state: PullRunState; already: boolean }

const answer = (run: PullRun, already = false) =>
  ok({ runId: run.id, state: run.state, already })

export async function requestMerge(
  db: Db,
  input: MergeInput,
  again = false,
): Promise<Result<Merge>> {
  const repo = await db.repo.findFirst({
    where: { id: input.repoId, orgId: input.orgId },
    include: { connection: { select: { provider: true } } },
  })
  if (!repo) return fail("NOT_FOUND", MERGE.noRepo)
  if (repo.connection.provider !== "github") {
    return fail("INVALID", MERGE.github)
  }
  const seen = await look(db, { repoId: repo.id, prNumber: input.number })
  if (!seen.ok) return seen
  const { pr, linked, sha } = seen
  const key = activeKey(repo.id, input.number)
  let existing = await db.pullRun.findUnique({ where: { activeKey: key } })

  if (pr.merged) return fail("CONFLICT", MERGE.merged)
  if (pr.state === "closed") return fail("CONFLICT", PULL_RUN.closed)
  if (pr.draft) return fail("CONFLICT", MERGE.draft)
  if (sha !== input.head || pr.base !== input.base) {
    return fail("CONFLICT", MERGE.changed)
  }
  // A fix run about to merge it itself would race this.
  const claimed = await fixClaim(db, repo.id, {
    number: input.number,
    head: pr.head,
  })
  if (claimed) return fail("CONFLICT", PULL_RUN.claimed(claimed.number))

  if (existing?.merge) return answer(existing, true)
  if (existing && existing.headSha !== sha) {
    if (existing.state !== "queued") return fail("CONFLICT", MERGE.older)
    await movePull(
      db,
      existing,
      { state: "cancelled", outcome: PULL_RUN.pushed },
      input.now,
      PULL_RUN.state.cancelled,
    )
    // One that waited for usage still has its session.
    if (existing.sessionId) await getFixer().archive(existing.sessionId)
    existing = null
  }
  const by = PULL_RUN.by(input.by, input.mcp)
  if (existing) {
    // The fixer is at it already: merge when it is green.
    if (!input.fix) return fail("CONFLICT", MERGE.confirmWorking)
    const attached = await movePull(
      db,
      existing,
      {
        merge: true,
        mergeBy: input.by,
        mayFix: true,
        fresh: true,
        acceptNoChecks: input.acceptNoChecks,
      },
      input.now,
      PULL_RUN.asked,
      by,
    )
    return attached ? answer(attached) : fail("CONFLICT", MERGE.again)
  }

  const checks = await linked.forge.getChecks(linked.repo, sha)
  if (!checks.ok) return checks
  const red =
    pr.mergeable === false ||
    checks.runs.some((check) => check.state === "failed")
  const running =
    pr.mergeable === null ||
    checks.runs.some((check) => check.state === "pending") ||
    repo.requiredChecks.some(
      (name) => !checks.runs.some((check) => check.name === name),
    )
  const fixable = pr.ownBranch && repo.fixingEnabled
  if (red && fixable) {
    const listed = await linked.forge.listOpenPullRequests(linked.repo)
    if (!listed.ok) return listed
    if (sharedHead(pr.head, repo, listed)) return fail("CONFLICT", MERGE.shared)
  }
  if (red) {
    if (!pr.ownBranch) return fail("CONFLICT", MERGE.fork)
    if (!repo.fixingEnabled) {
      return fail("CONFLICT", MERGE.fixingOff(repo.fullName))
    }
    if (!input.fix) return fail("CONFLICT", MERGE.confirmFix)
  } else if (!running && checks.runs.length === 0 && !input.acceptNoChecks) {
    return fail("CONFLICT", MERGE.confirmNoChecks)
  }

  // A run gave up on checks that never ran on this head: they are named, and
  // the person says to merge without them.
  const gaveUp = await db.pullRun.findFirst({
    where: {
      repoId: repo.id,
      prNumber: input.number,
      headSha: sha,
      NOT: { missingChecks: { isEmpty: true } },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { missingChecks: true },
  })
  const absent = (gaveUp?.missingChecks ?? []).filter(
    (name) => !checks.runs.some((check) => check.name === name),
  )
  const told = input.acceptMissing ?? []
  if (!red && absent.some((name) => !told.includes(name))) {
    return fail("CONFLICT", MERGE.confirmMissing(oneLine(absent.join(", "))))
  }
  const accepted = red ? [] : absent

  const at = input.now
  // Checks start at a push. Where none have by now and they said to merge
  // without, there is nothing to wait for; after a newer push, what is left.
  const settled = new Date(at.getTime() - CI_SETTLE_MS)
  const quiet =
    input.acceptNoChecks && checks.runs.length === 0 && pr.updatedAt
      ? pr.updatedAt
      : at
  const since = new Date(Math.min(Math.max(+quiet, +settled), +at))
  const { count } = await db.pullRun.createMany({
    // Pressed twice at once: one run.
    skipDuplicates: true,
    data: {
      orgId: repo.orgId,
      repoId: repo.id,
      prNumber: input.number,
      activeKey: key,
      title: pr.title.slice(0, 300),
      headRef: pr.head,
      baseRef: pr.base,
      state: red ? "queued" : "checking",
      trigger: "merge",
      askedBy: input.by,
      merge: true,
      mergeBy: input.by,
      mayFix: input.fix && fixable,
      acceptNoChecks: input.acceptNoChecks,
      acceptedChecks: accepted,
      fresh: true,
      startSha: sha,
      headSha: sha,
      checkingAt: red ? null : since,
      createdAt: at,
      updatedAt: at,
      timeline: [{ at: at.toISOString(), event: PULL_RUN.asked, detail: by }],
    },
  })
  const run = await db.pullRun.findUnique({ where: { activeKey: key } })
  if (!run) return fail("CONFLICT", MERGE.again)
  if (count === 0) {
    if (run.merge) return answer(run, true)
    // The rule queued one a moment ago: the press goes onto that one.
    return again ? fail("CONFLICT", MERGE.again) : requestMerge(db, input, true)
  }
  if (red) {
    await wakeRepo(db, repo.id, "pull request to merge")
    return answer(run)
  }
  // Merged at once only where every check that must show is known and passed.
  // Else CI may not have registered yet: the run waits for it to settle.
  const none = checks.runs.length === 0 && since <= settled
  if (running || (repo.requiredChecks.length === 0 && !none)) {
    return answer(run)
  }
  const before = await checksBefore(db, linked, run)
  if (!before.ok) return before
  const expected = before.names.filter((name) => !accepted.includes(name))
  if (expected.some((name) => !checks.runs.some((c) => c.name === name))) {
    return answer(run)
  }

  await finishMerge(db, run, { pr, linked }, at)
  const after = await db.pullRun.findUniqueOrThrow({ where: { id: run.id } })
  return after.state === "stopped"
    ? fail("CONFLICT", after.outcome ?? MERGE.again)
    : answer(after)
}

/**
 * Takes back a waiting merge. A run the press started ends with its session;
 * one that was at work already goes on, and merges nothing.
 */
export async function cancelMerge(
  db: Db,
  input: {
    orgId: string
    runId: string
    by: string
    mcp: boolean
    now: Date
  },
): Promise<Result<{ runId: string }>> {
  // Twice: a pass may write between the read and the write.
  for (let attempt = 0; attempt < 3; attempt++) {
    const run = await db.pullRun.findFirst({
      where: { id: input.runId, orgId: input.orgId },
    })
    if (!run) return fail("NOT_FOUND", PULLS.noRun)
    if (isOver(run.state) || !run.merge) {
      return fail("CONFLICT", MERGE.nothingWaits)
    }
    if (run.state === "merging") return fail("CONFLICT", PULLS.busy)
    const by = PULL_RUN.by(input.by, input.mcp)
    const whole = run.trigger === "merge"
    const cancelled = await movePull(
      db,
      run,
      whole
        ? {
            state: "cancelled",
            merge: false,
            outcome: PULL_RUN.cancelledBy(input.by),
            blockedOn: null,
          }
        : {
            merge: false,
            mergeBy: null,
            // A verdict must not bring back what a person took back.
            ...(run.judging
              ? {
                  judging: false,
                  verdict: "person" as const,
                  reason: PULL_RUN.cancelledBy(input.by),
                }
              : {}),
          },
      input.now,
      PULL_RUN.cancelledMerge,
      by,
    )
    if (!cancelled) continue
    if (whole && cancelled.sessionId) {
      await getFixer().stop(cancelled.sessionId)
      await getFixer().archive(cancelled.sessionId)
    }
    await wakeRepo(db, cancelled.repoId, "merge cancelled")
    return ok({ runId: run.id })
  }
  return fail("CONFLICT", MERGE.again)
}
