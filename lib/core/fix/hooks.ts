import type { Db } from "@/lib/db"

/** The forge says a pull request was merged. */
export async function pullRequestMerged(
  _db: Db,
  _input: { repoId: string; prNumber: number },
): Promise<void> {
  // TODO(seam:fixer)
}
