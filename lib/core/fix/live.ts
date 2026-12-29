import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"

import { UNFINISHED_STATES } from "./states"

/**
 * The one run of an issue that is not over, also where its pull request or its
 * question waits for a person. Never one that only reproduces.
 */
export const liveRun = (db: Db, issueId: string): Promise<FixRun | null> =>
  db.fixRun.findFirst({
    where: {
      issueId,
      reproduceOnly: false,
      state: { in: UNFINISHED_STATES },
    },
    orderBy: { number: "desc" },
  })

type Waits = Pick<
  FixRun,
  | "state"
  | "waitingForId"
  | "waitingForIssueId"
  | "waitingForPull"
  | "waitingForTools"
>

/** For another fix, an issue, a pull request or an answer about a tool. */
export const waits = (run: Waits): boolean =>
  run.waitingForId !== null ||
  run.waitingForIssueId !== null ||
  run.waitingForPull !== null ||
  run.waitingForTools

/** Nothing works on it, so a person's Fix has it go on. */
export const goesOnWithFix = (run: Waits): boolean =>
  ["pr_open", "pr_for_human", "waiting_outside", "paused"].includes(
    run.state,
  ) || waits(run)
