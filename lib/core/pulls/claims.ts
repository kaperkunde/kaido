import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"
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
  "waiting_outside",
]

/** As `fixClaim`, for a run of the pull request that was read already. */
export const holds = (run: Pick<FixRun, "state" | "prNumber">) =>
  WORKING.includes(run.state) ||
  run.state === "paused" ||
  (run.state === "queued" && run.prNumber !== null)

/**
 * The fix run merges this pull request without anybody's press. Else it leaves
 * it to a person once it is done.
 */
export const mergesItself = (
  run: Pick<FixRun, "strategy" | "targetBranch" | "prNumber">,
  pull: { number: number; base: string },
) =>
  run.strategy === "merge_dev" &&
  run.targetBranch === pull.base &&
  (run.prNumber === null || run.prNumber === pull.number)

/** The fix run that has this branch or pull request to itself, if any. */
export async function fixClaim(
  db: Db,
  repoId: string,
  pull: { number: number; head: string },
) {
  return db.fixRun.findFirst({
    where: {
      repoId,
      OR: [
        {
          // One that asked something goes on in its session with the answer.
          state: { in: [...WORKING, "paused"] },
          OR: [
            { branch: pull.head },
            { testBranch: pull.head },
            { prNumber: pull.number },
          ],
        },
        // Its session goes on here as soon as it is its turn.
        { state: "queued", prNumber: pull.number },
      ],
    },
    select: {
      id: true,
      number: true,
      state: true,
      strategy: true,
      targetBranch: true,
      prNumber: true,
    },
  })
}
