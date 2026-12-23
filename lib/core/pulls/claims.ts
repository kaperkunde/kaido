import type { Db } from "@/lib/db"
import type { FixState } from "@/lib/generated/prisma/enums"

/**
 * The states in which a fix run still works on its branch or judges it. A run
 * at `pr_open` or later waits for a person, so its pull request is free.
 */
export const WORKING: FixState[] = [
  "starting",
  "session_running",
  "blocked",
  "branch_pushed",
  "waiting_ci",
]

/** The fix run that has this branch or pull request to itself, if any. */
export async function fixClaim(
  db: Db,
  repoId: string,
  pull: { number: number; head: string },
) {
  return db.fixRun.findFirst({
    where: {
      repoId,
      state: { in: WORKING },
      OR: [
        { branch: pull.head },
        { testBranch: pull.head },
        { prNumber: pull.number },
      ],
    },
    select: { number: true },
  })
}
