import type { Db } from "@/lib/db"

import { settle } from "./settle"
import { move } from "./store"

/** The forge says a pull request was merged. */
export async function pullRequestMerged(
  db: Db,
  input: { repoId: string; prNumber: number },
): Promise<void> {
  const runs = await db.fixRun.findMany({
    where: {
      repoId: input.repoId,
      prNumber: input.prNumber,
      state: { in: ["pr_open", "pr_for_human", "waiting_ci"] },
    },
  })
  for (const run of runs) {
    const merged = await move(
      db,
      run,
      { state: "merged", outcome: "Pull request merged" },
      new Date(),
      "Merged",
      `#${input.prNumber}`,
    )
    if (merged) await settle(db, merged)
  }
}
