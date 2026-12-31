import type { Db, DbTx } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"
import { CHECKS, RESUME } from "@/lib/strings/fix"

import { fixerOf } from "./fixer"
import { wakeRepo } from "./queue"
import { archiveSession } from "./settle"
import { CI, UNFINISHED_STATES } from "./states"
import { move } from "./store"

/** Its pull request is with a person, and no session works on it. */
const AT_REST: FixRun["state"][] = ["pr_open", "pr_for_human"]

/**
 * The issue is closed, or moves to another repository (`why`): whatever works
 * on it stops, and nothing is opened afterwards. A pull request that is there stays for a person.
 */
export async function endRuns(
  db: Db,
  issueId: string,
  now: Date,
  why: string = RESUME.closed,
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
        { state: "cancelled", outcome: why, blockedOn: null },
        now,
        why,
      )
      if (!ended) continue
      if (ended.sessionId) {
        await (await fixerOf(db, ended)).stop(ended.sessionId)
        await archiveSession(db, ended)
      }
      await wakeRepo(db, ended.repoId, why)
    }
  }
}

/**
 * The issue is opened again: what was approved before it was closed does not
 * count any more. A run that is still there keeps its pull request, and a
 * person merges it. In one transaction with the issue's own change, so that no
 * pass finds the one without the other.
 */
export async function endApproval(tx: DbTx, issueId: string): Promise<void> {
  const runs = {
    issueId,
    strategy: "merge_dev",
    state: { in: UNFINISHED_STATES },
  } as const
  // They would have gone on by themselves, and say so.
  await tx.fixRun.updateMany({
    where: {
      ...runs,
      state: "pr_for_human",
      ciState: { in: [CI.timedOut, CI.turn] },
    },
    data: { ciState: CI.timedOut, outcome: CHECKS.reopened },
  })
  await tx.fixRun.updateMany({
    where: runs,
    data: { strategy: "pr", deliveryByRules: false },
  })
}
