import type { FixRun } from "@/lib/generated/prisma/client"
import type { AbandonReason, FixState } from "@/lib/generated/prisma/enums"

/**
 * A run in one of these holds one of its repository's places, unless it waits
 * for another fix (`waitingForId`), an issue (`waitingForIssueId`), a pull
 * request (`waitingForPull`) or an answer about a tool (`waitingForTools`).
 */
export const BUSY_STATES: FixState[] = [
  "starting",
  "session_running",
  "blocked",
  "branch_pushed",
  "waiting_ci",
]

/** Its session can take a message. */
export const LISTENING: FixState[] = ["session_running", "blocked"]

/** The timeline event of a new session. */
export const STARTED = "Session started"

/** The `where` for runs that wait for no other fix, issue, pull request or tool. */
export const NOT_WAITING = {
  waitingForId: null,
  waitingForIssueId: null,
  waitingForPull: null,
  waitingForTools: false,
} as const

/** The run is over. `pr_open` is not: it waits for a person to merge. */
export const FINAL_STATES: FixState[] = [
  "merged",
  "pr_for_human",
  "branch_only",
  "failed",
  "cancelled",
  "abandoned",
  "reproduced",
  "not_reproduced",
  "passed",
]

/** Under way. `paused` is neither this nor over: it holds nothing up. */
export const ACTIVE_STATES: FixState[] = [
  "queued",
  ...BUSY_STATES,
  "pr_open",
  "waiting_outside",
]

/** Under way, or waiting for a person: to answer, or to merge. */
export const UNFINISHED_STATES: FixState[] = [
  ...ACTIVE_STATES,
  "paused",
  "pr_for_human",
]

export function isFinal(state: FixState): boolean {
  return FINAL_STATES.includes(state)
}

/**
 * Whether the run stopped on a question to a person. A run from before
 * sessions were kept is `abandoned`: its answer starts a new run. Whether it
 * still waits is `questionOf` (`question.ts`).
 */
export function asksPerson(run: {
  state: FixState
  abandonReason?: AbandonReason | null
}): boolean {
  return (
    run.abandonReason === "needs_person" &&
    (run.state === "paused" || run.state === "abandoned")
  )
}

/**
 * Its pull request waits for a person, for another reason than its checks: they
 * merge it, or look at what it changes. When those fail its session gets them,
 * as `ciState` does not say yet that it could not put them right
 * (`checksOfWaiting` in `machine.ts`).
 */
export const repairsChecks = (
  run: Pick<FixRun, "state" | "ciState" | "sessionId" | "headSha">,
): boolean =>
  (run.state === "pr_open" || run.state === "pr_for_human") &&
  (run.ciState === null || run.ciState === CI.passed) &&
  run.sessionId !== null &&
  run.headSha !== null

/** The outcome of a run whose pull request was turned down. */
export const CLOSED_UNMERGED = "Closed without merging"

/** What became of a run's checks, as `ciState` says it. */
export const CI = {
  pending: "pending",
  /** Pending, and all that is left is queued (`free-machine.ts`). */
  queued: "waiting for a machine",
  /** All but the slow checks passed: in line for a batch (lib/core/batches). */
  batch: "in a batch",
  passed: "passed",
  failed: "failed",
  /** So a person has it: its own checks can all have passed. */
  failedInBatch: "failed in its batch",
  timedOut: "timed out",
  /** They came in after that, and another late one goes first (`late.ts`). */
  turn: "waiting for its turn",
  /** They passed, and the newest target branch may not be brought in. */
  permission: "waiting for a permission",
  none: "no checks",
  conflicts: "conflicts",
}
