import type { Db } from "@/lib/db"

import { settle } from "./settle"
import { ACTIVE_STATES } from "./states"
import { move } from "./store"

/**
 * The forge says a pull request was merged, or its commits are in the main
 * branch, which `outcome` then says.
 */
export async function pullRequestMerged(
  db: Db,
  input: { repoId: string; prNumber: number; outcome?: string },
): Promise<void> {
  const runs = await db.fixRun.findMany({
    where: {
      repoId: input.repoId,
      prNumber: input.prNumber,
      // Also while its session works on a comment, or waits.
      state: { in: [...ACTIVE_STATES, "paused", "pr_for_human"] },
    },
  })
  for (const run of runs) {
    const merged = await move(
      db,
      run,
      { state: "merged", outcome: input.outcome ?? "Pull request merged" },
      new Date(),
      "Merged",
      `#${input.prNumber}`,
    )
    if (merged) await settle(db, merged)
  }
}
