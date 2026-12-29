import { fixRunSettled } from "@/lib/core/review/hooks"
import type { Db } from "@/lib/db"
import type { FixRun, Prisma } from "@/lib/generated/prisma/client"
import { RESUME } from "@/lib/strings/fix"

import { fixerOf } from "./fixer"
import { move } from "./store"

/** Archiving is tidiness: a fixer that does not answer changes nothing. */
export async function archiveSession(
  db: Db,
  run: Pick<FixRun, "sessionId" | "fixerId">,
) {
  if (run.sessionId) await (await fixerOf(db, run)).archive(run.sessionId)
}

/**
 * A run is over, or paused: tell the reviewer's side, and put the session
 * away. A paused run keeps its session, and so does one whose pull request is
 * with a person: a comment can send it on until that is merged or closed.
 */
export async function settle(db: Db, run: FixRun): Promise<void> {
  if (run.state !== "paused" && run.state !== "pr_for_human") {
    // It is taken out of the archive again where a person says to go on.
    await archiveSession(db, run)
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
 * session pushed was checked. Unless the issue is closed, or is being
 * (`closing`): then the run is over, and its pull request is left to a person.
 */
export async function endPaused(
  db: Db,
  where: Prisma.FixRunWhereInput,
  now: Date,
  closing = false,
): Promise<void> {
  const runs = await db.fixRun.findMany({
    where: { AND: [where, { state: "paused" }] },
    include: { issue: { select: { status: true } } },
  })
  for (const run of runs) {
    const closed = closing || run.issue.status === "closed"
    const goesOn = run.prNumber !== null && !closed
    const ended = await move(
      db,
      run,
      goesOn
        ? { state: "branch_pushed", abandonReason: null, outcome: null }
        : {
            state: "cancelled",
            outcome: closed ? RESUME.closed : RESUME.ended,
          },
      now,
      closed ? RESUME.closed : RESUME.ended,
    )
    if (ended && !goesOn) await archiveSession(db, ended)
  }
}
