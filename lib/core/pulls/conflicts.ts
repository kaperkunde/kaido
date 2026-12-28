import type { Db } from "@/lib/db"

import { careForConflicts, ruleCapReached } from "./care"
import { listOpenPulls } from "./list"
import { storedPulls } from "./snapshot"

/**
 * Conflicts with the base branch are no question for a person. The fixer solves
 * them within minutes, and does not wait for the scheduled look (./care), so
 * that all a person is asked is whether to merge. A merge that was asked for
 * goes back to the fixer by itself (./run).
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
      if (await ruleCapReached(db, orgId, now, org.pullRunsPerDay)) continue
      const filter = { repoId, limit: 0 }
      const { toSolve } = await listOpenPulls(db, orgId, filter, now)
      const numbers = toSolve.map((pull) => pull.number)
      if (numbers.length > 0) await careForConflicts(db, repoId, numbers, now)
    } catch (error) {
      // Only the class of error: a message may carry a title.
      console.error(
        "[pulls] conflicts not taken up",
        error instanceof Error ? error.name : "error",
      )
    }
  }
}
