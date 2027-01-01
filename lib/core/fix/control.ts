import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { QueueFixInput } from "@/lib/core/contracts/seams"
import { withIssueLock } from "@/lib/core/issues/lock"
import { fixRepos } from "@/lib/core/review/execute"
import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"
import { OUTSIDE, REPRODUCE, WAIT } from "@/lib/strings/fix"

import { cancelAsks } from "./access-open"
import { openQuestion } from "./abandon"
import { mayTake } from "./choose"
import { questionSettled } from "./comments"
import { failedAt } from "./elsewhere"
import { endSession, noteWorks } from "./left-session"
import { queueFixRun, wakeRepo } from "./queue"
import { settle } from "./settle"
import { ACTIVE_STATES, isFinal, NOT_WAITING } from "./states"
import { move } from "./store"

/** A person stops a run, or tries one again. */

/** Whether the question on the issue's screen is this run's. */
async function waitsForAnswer(db: Db, run: FixRun): Promise<boolean> {
  const asked = await openQuestion(db, run.issueId)
  if (asked?.run.runId !== run.id) return false
  const shown = await db.verdict.count({
    where: {
      issueId: run.issueId,
      state: "awaiting_review",
      fixerNote: run.abandonNote,
    },
  })
  return shown > 0
}

/**
 * Its session is put away and nothing of it is merged. The issue asks a person
 * whether to try again, also where the run waited for an answer.
 */
export async function stopFixRun(
  db: Db,
  runId: string,
  by: string,
  now: Date,
): Promise<Result<{ runId: string }>> {
  // Twice: a pass may move the run between the read and the write.
  for (let attempt = 0; attempt < 3; attempt++) {
    const run = await db.fixRun.findUnique({ where: { id: runId } })
    if (!run) return fail("NOT_FOUND", "That fix run does not exist.")
    const asks = await waitsForAnswer(db, run)
    // One that asked can be over, from before sessions were kept.
    if (isFinal(run.state) && !asks) {
      return fail("CONFLICT", "That run has ended.")
    }
    const stopped = await move(
      db,
      run,
      { state: "cancelled", outcome: "Stopped", blockedOn: null },
      now,
      "Stopped",
      `by ${by}`,
    )
    if (!stopped) continue
    if (stopped.sessionId && !isFinal(run.state)) {
      if (await endSession(db, stopped, now)) await noteWorks(db, stopped, now)
    }
    await settle(db, stopped)
    await wakeRepo(db, stopped.repoId, "run stopped")
    return ok({ runId })
  }
  return fail("CONFLICT", "The run changed. Try again.")
}

/** What failed for a reason outside the code passes: nothing is left to do. */
export async function endPassed(db: Db, run: FixRun, now: Date) {
  const ended = await move(
    db,
    run,
    {
      state: "passed",
      outcome: OUTSIDE.passes,
      blockedOn: null,
      error: null,
      limitedAt: null,
    },
    now,
    OUTSIDE.passed,
  )
  if (ended) await settle(db, ended)
}

/**
 * A run that waits for another fix, an issue, a pull request or a tool takes
 * the next free place.
 */
export async function startWaitingRun(
  db: Db,
  runId: string,
  by: string,
  now: Date,
): Promise<Result<{ runId: string }>> {
  const run = await db.fixRun.findUnique({ where: { id: runId } })
  if (!run) return fail("NOT_FOUND", "That fix run does not exist.")
  // One that is ready has nothing to start: its pull request has to wait.
  if (
    run.state !== "queued" ||
    !(
      run.waitingForId ||
      run.waitingForIssueId ||
      run.waitingForPull ||
      run.waitingForTools
    )
  ) {
    return fail("CONFLICT", WAIT.notWaiting)
  }
  const started = await move(
    db,
    run,
    { ...NOT_WAITING },
    now,
    WAIT.startedBy(by),
  )
  if (!started) return fail("CONFLICT", "The run changed. Try again.")
  // It goes on without an answer, so none is asked for any more.
  if (run.waitingForTools) await cancelAsks(db, runId, now)
  await wakeRepo(db, run.repoId, "started by a person")
  return ok({ runId })
}

/**
 * The same run goes on, with its branch and its pull request. One that never
 * began is a new run, with the repository's settings as they are.
 */
export async function retryFixRun(
  db: Db,
  runId: string,
  by?: string,
  /** The session provider it goes to, once that has usage. Left out: one that failed goes last. */
  provider?: string,
): Promise<Result<{ runId: string; number: number }>> {
  const found = await db.fixRun.findUnique({ where: { id: runId } })
  if (!found) return fail("NOT_FOUND", "That fix run does not exist.")
  // Two at once would each find that no run is live.
  return withIssueLock(found.issueId, () =>
    retryLocked(db, runId, by, provider),
  )
}

async function retryLocked(
  db: Db,
  runId: string,
  by: string | undefined,
  provider: string | undefined,
): Promise<Result<{ runId: string; number: number }>> {
  const run = await db.fixRun.findUniqueOrThrow({
    where: { id: runId },
    include: { issue: true },
  })
  if (run.state !== "failed" && run.state !== "cancelled") {
    return fail("CONFLICT", "Only a failed or stopped run can be tried again.")
  }
  if (provider) {
    const may = await mayTake(db, run, provider, new Date())
    if (!may.ok) return may
  }
  const again = { provider: provider ?? null, last: failedAt(run) }
  // Reproducing again leaves the issue as it is.
  if (run.reproduceOnly) {
    return queueReproduction(db, {
      issueId: run.issueId,
      repoId: run.repoId,
      again,
    })
  }
  if (run.issue.status === "closed") {
    return fail("CONFLICT", "The issue is closed.")
  }
  const queued = await queueFixRun(db, {
    issueId: run.issueId,
    repoId: run.repoId,
    verdictId: run.verdictId,
    by,
    goOn: true,
    again,
  })
  if (!queued.ok) return queued
  await questionSettled(db, run.issueId)
  return ok({ runId: queued.fixRun.id, number: queued.fixRun.number })
}

/**
 * Writes a failing test for a reviewed bug, and nothing more. The issue stays
 * as it is; a later fix starts from the test.
 */
export async function reproduceIssue(
  db: Db,
  input: { issueId: string; repoId?: string },
): Promise<Result<{ runId: string; number: number }>> {
  return withIssueLock(input.issueId, () => queueReproduction(db, input))
}

async function queueReproduction(
  db: Db,
  input: Pick<QueueFixInput, "issueId" | "again"> & { repoId?: string },
): Promise<Result<{ runId: string; number: number }>> {
  const issue = await db.issue.findUnique({ where: { id: input.issueId } })
  if (!issue) return fail("NOT_FOUND", "That issue does not exist.")
  if (issue.kind !== "bug" || !issue.lastReviewedAt) {
    return fail("CONFLICT", REPRODUCE.reviewedBug)
  }
  if (issue.status === "closed") {
    return fail("CONFLICT", "The issue is closed.")
  }
  if (issue.confidential) return fail("CONFLICT", REPRODUCE.confidential)
  const repos = issue.appUndecided ? [] : await fixRepos(db, issue.appId)
  const repoId = input.repoId ?? (repos.length === 1 ? repos[0]!.id : null)
  if (!repoId) {
    return repos.length === 0
      ? fail("CONFLICT", REPRODUCE.noRepo)
      : fail("INVALID", REPRODUCE.chooseRepo, { field: "repoId" })
  }
  const busy = await db.fixRun.findFirst({
    where: {
      issueId: issue.id,
      reproduceOnly: false,
      state: { in: ACTIVE_STATES },
    },
  })
  if (busy) return fail("CONFLICT", REPRODUCE.busy)
  const queued = await queueFixRun(db, {
    issueId: issue.id,
    repoId,
    reproduceOnly: true,
    again: input.again,
  })
  if (!queued.ok) return queued
  return ok({ runId: queued.fixRun.id, number: queued.fixRun.number })
}
