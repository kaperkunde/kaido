/**
 * What an issue or a pull request is at. One answer for every list, card,
 * count, page and agent (ARCHITECTURE.md, "One state, one owner").
 */

export const STATES = [
  "triage",
  "needs_you",
  "fixing",
  "waiting",
  "on_hold",
  "done",
] as const
export type StateName = (typeof STATES)[number]

/** Who has it. Triage until the fixer's first run starts, then the fixer. */
export const OWNERS = ["triage", "fixer"] as const
export type Owner = (typeof OWNERS)[number]

/** Whose move it is. */
export const NEXT = ["triage", "fixer", "you", "reporter", "nobody"] as const
export type Next = (typeof NEXT)[number]

export const REASONS = [
  // triage
  "new",
  "soon",
  "scheduled",
  "unscheduled",
  "no_model",
  "answered",
  "reading",
  "writing",
  "choosing_app",
  // needs_you
  "question",
  "permission",
  "session",
  "access",
  "tool",
  "app",
  "failed",
  "stopped",
  "no_pull_request",
  "reopened",
  "merge",
  "blocked_merge",
  "signed_out",
  "no_app",
  // fixing
  "in_line",
  "working",
  "tests",
  "test_turn",
  "merge_turn",
  "merging",
  // waiting
  "reporter",
  "issue",
  "pull_request",
  "release",
  "package",
  "machine",
  "fix_limit",
  "cannot_start",
  "usage",
  "fixer_paused",
  "fixing_off",
  "update_age",
  "rule_time",
  "update_bot",
  "day_limit",
  "outside",
  "author",
  "dependency",
  "draft",
  "forge",
  "next_run",
  "may_pass",
  // on_hold
  "held",
  // done
  "fixed",
  "wont_fix",
  "not_a_bug",
  "spam",
  "duplicate",
  "recovered",
  "merged",
  "closed",
  // of a run alone: how it ended, where its issue is at something else
  "no_change",
  "reproduced",
  "not_reproduced",
  "checks_passed",
] as const
export type Reason = (typeof REASONS)[number]

export type State = {
  state: StateName
  reason: Reason
  owner: Owner
  next: Next
  /** What it waits for, who holds it, or what it is a duplicate of. */
  what: string | null
  since: Date | null
}

/** The same, for screens and agents. */
export type StateView = Omit<State, "since"> & {
  /** "Fixer needs you" and "2 h" apart: the time is the reader's. */
  title: string
  says: string | null
  since: string | null
}
