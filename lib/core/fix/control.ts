import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Db } from "@/lib/db"

import { getFixer } from "./fixer"
import { queueFixRun, wakeRepo } from "./queue"
import { settle } from "./settle"
import { isFinal } from "./states"
import { move } from "./store"

/** A person stops a run, or tries one again. */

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
    if (isFinal(run.state)) return fail("CONFLICT", "That run has ended.")
    const stopped = await move(
      db,
      run,
      { state: "cancelled", outcome: "Stopped", blockedOn: null },
      now,
      "Stopped",
      `by ${by}`,
    )
    if (!stopped) continue
    if (stopped.sessionId) await getFixer().stop(stopped.sessionId)
    await settle(db, stopped)
    await wakeRepo(db, stopped.repoId, "run stopped")
    return ok({ runId })
  }
  return fail("CONFLICT", "The run changed. Try again.")
}

/** A new run for the same issue, with the repository's settings as they are. */
export async function retryFixRun(
  db: Db,
  runId: string,
): Promise<Result<{ runId: string; number: number }>> {
  const run = await db.fixRun.findUnique({
    where: { id: runId },
    include: { issue: true },
  })
  if (!run) return fail("NOT_FOUND", "That fix run does not exist.")
  if (run.state !== "failed" && run.state !== "cancelled") {
    return fail("CONFLICT", "Only a failed or stopped run can be tried again.")
  }
  if (run.issue.status === "closed") {
    return fail("CONFLICT", "The issue is closed.")
  }
  const queued = await queueFixRun(db, {
    issueId: run.issueId,
    repoId: run.repoId,
    verdictId: run.verdictId,
  })
  if (!queued.ok) return queued
  await db.issue.update({
    where: { id: run.issueId },
    data: { status: "fix_running" },
  })
  return ok({ runId: queued.fixRun.id, number: queued.fixRun.number })
}
