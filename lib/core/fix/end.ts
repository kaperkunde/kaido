import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"
import { RESUME } from "@/lib/strings/fix"

import { fixerOf } from "./fixer"
import { wakeRepo } from "./queue"
import { archiveSession } from "./settle"
import { UNFINISHED_STATES } from "./states"
import { move } from "./store"

/** Its pull request is with a person, and no session works on it. */
const AT_REST: FixRun["state"][] = ["pr_open", "pr_for_human"]

/**
 * The issue is closed: whatever works on it stops, and nothing is opened
 * afterwards. A pull request that is there stays for a person.
 */
export async function endRuns(
  db: Db,
  issueId: string,
  now: Date,
): Promise<void> {
  // Twice: a pass may move a run between the read and the write.
  for (let attempt = 0; attempt < 3; attempt++) {
    const runs = await db.fixRun.findMany({
      where: {
        issueId,
        state: {
          in: UNFINISHED_STATES.filter((state) => !AT_REST.includes(state)),
        },
      },
    })
    if (runs.length === 0) return
    for (const run of runs) {
      const ended = await move(
        db,
        run,
        { state: "cancelled", outcome: RESUME.closed, blockedOn: null },
        now,
        RESUME.closed,
      )
      if (!ended) continue
      if (ended.sessionId) {
        await (await fixerOf(db, ended)).stop(ended.sessionId)
        await archiveSession(db, ended)
      }
      await wakeRepo(db, ended.repoId, "issue closed")
    }
  }
}
