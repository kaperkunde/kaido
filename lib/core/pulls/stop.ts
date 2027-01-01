import { fixerOf } from "@/lib/core/fix/fixer"
import { endSession, noteWorks } from "@/lib/core/fix/left-session"
import { wakeRepo } from "@/lib/core/fix/queue"
import type { Db } from "@/lib/db"
import type { PullRun } from "@/lib/generated/prisma/client"
import { PULL_RUN } from "@/lib/strings/pulls"

import { isOver, movePull } from "./store"

/** Its session is over. */
export async function archive(
  db: Db,
  run: Pick<PullRun, "sessionId" | "fixerId">,
) {
  if (run.sessionId) await (await fixerOf(db, run)).archive(run.sessionId)
}

/** A person stops a run. */
export async function stopPullRun(
  db: Db,
  runId: string,
  orgId: string,
  by: string,
  now: Date,
): Promise<{ ok: true } | { ok: false; reason: "none" | "over" | "busy" }> {
  // Twice: a pass may write between the read and the write.
  for (let attempt = 0; attempt < 3; attempt++) {
    const run = await db.pullRun.findFirst({ where: { id: runId, orgId } })
    if (!run) return { ok: false, reason: "none" }
    if (isOver(run.state)) return { ok: false, reason: "over" }
    if (run.state === "merging") return { ok: false, reason: "busy" }
    const stopped = await movePull(
      db,
      run,
      {
        state: "cancelled",
        outcome: PULL_RUN.stoppedBy(by),
        blockedOn: null,
        // It is not judged again until it changes.
        ...(run.judging
          ? {
              verdict: "person",
              reason: PULL_RUN.stoppedBy(by),
              waitsUntil: null,
            }
          : {}),
      },
      now,
      "Stopped",
      `by ${by}`,
    )
    if (!stopped) continue
    if (await endSession(db, stopped, now)) await noteWorks(db, stopped, now)
    await wakeRepo(db, stopped.repoId, "pull request run stopped")
    return { ok: true }
  }
  return { ok: false, reason: "busy" }
}
