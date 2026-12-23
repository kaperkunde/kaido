import { fixRunSettled } from "@/lib/core/review/hooks"
import type { Db } from "@/lib/db"
import type { FixRun, Prisma } from "@/lib/generated/prisma/client"
import { RESUME } from "@/lib/strings/fix"

import { getFixer } from "./fixer"
import { move } from "./store"

/** Archiving is tidiness: a fixer that does not answer changes nothing. */
export async function archiveSession(run: Pick<FixRun, "sessionId">) {
  if (run.sessionId) await getFixer().archive(run.sessionId)
}

/**
 * A run is over, or paused: tell the reviewer's side, and put the session
 * away. A paused run keeps its session, and so does one whose pull request is
 * with a person: a comment can send it on until that is merged or closed.
 */
export async function settle(db: Db, run: FixRun): Promise<void> {
  if (run.state !== "paused" && run.state !== "pr_for_human") {
    await archiveSession(run)
  }
  try {
    await fixRunSettled(db, run.id)
  } catch (error) {
    console.error(`[fix] settling run ${run.id} failed`, error)
  }
}

/**
 * Paused runs that nobody will answer any more: the issue was decided
 * otherwise. One with an open pull request goes back to that, once what its
 * session pushed was checked.
 */
export async function endPaused(
  db: Db,
  where: Prisma.FixRunWhereInput,
  now: Date,
): Promise<void> {
  const runs = await db.fixRun.findMany({
    where: { AND: [where, { state: "paused" }] },
  })
  for (const run of runs) {
    const ended = await move(
      db,
      run,
      run.prNumber
        ? { state: "branch_pushed", abandonReason: null, outcome: null }
        : { state: "cancelled", outcome: RESUME.ended },
      now,
      RESUME.ended,
    )
    if (ended && !ended.prNumber) await archiveSession(ended)
  }
}
