import type { Db } from "@/lib/db"

import {
  careForSome,
  conflictCapReached,
  onlyConflicts,
  ruleCapReached,
} from "./care"
import { listOpenPulls } from "./list"
import { storedPulls } from "./snapshot"

/**
 * Conflicts with the base branch are no question for a person. The fixer solves
 * them within minutes, and does not wait for the scheduled look (./care), so
 * that all a person is asked is whether to merge. A merge that was asked for
 * goes back to the fixer by itself (./run). One that a person opened is left
 * alone until nobody has pushed to it for a while.
 */

export async function solveConflicts(db: Db, now: Date): Promise<void> {
  const repos = await db.repo.findMany({
    where: {
      fixingEnabled: true,
      connection: { provider: "github" },
      org: { pullCare: true },
    },
    select: {
      id: true,
      orgId: true,
      org: { select: { pullRunsPerDay: true } },
      pullRequestSnapshot: { select: { items: true } },
    },
  })
  const due = repos.filter((repo) =>
    storedPulls(repo.pullRequestSnapshot?.items).some(
      (pull) => pull.conflicts === true,
    ),
  )
  for (const { id: repoId, orgId, org } of due) {
    try {
      const limit = org.pullRunsPerDay
      if (await ruleCapReached(db, orgId, now, limit)) continue
      if (await conflictCapReached(db, orgId, now, limit)) continue
      const filter = { repoId, limit: 0 }
      const { toSolve } = await listOpenPulls(db, orgId, filter, now)
      const heads = new Map(toSolve.map((pull) => [pull.number, pull.head]))
      if (heads.size > 0) {
        await careForSome(db, repoId, { heads, fits: onlyConflicts }, now)
      }
    } catch (error) {
      // Only the class of error: a message may carry a title.
      console.error(
        "[pulls] conflicts not taken up",
        error instanceof Error ? error.name : "error",
      )
    }
  }
}
