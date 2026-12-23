import type { FixState } from "@/lib/generated/prisma/enums"

/** A run in one of these holds its repository: the next one waits. */
export const BUSY_STATES: FixState[] = [
  "starting",
  "session_running",
  "blocked",
  "branch_pushed",
  "waiting_ci",
]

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
]

export const ACTIVE_STATES: FixState[] = ["queued", ...BUSY_STATES, "pr_open"]

export function isFinal(state: FixState): boolean {
  return FINAL_STATES.includes(state)
}
