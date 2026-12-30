/**
 * What an admin can get a mail about as it happens (`find.ts` looks for each).
 * The ids are stored: one that is renamed is off for everybody.
 */
export const ADMIN_EVENTS = [
  // For you
  "issue_needs_you",
  "pull_needs_you",
  // Issues
  "issue_new",
  "report_added",
  "issue_triaged",
  "issue_fixed",
  "issue_closed",
  "issue_reopened",
  "message_new",
  // Fixes and pull requests
  "fix_started",
  "fix_failed",
  "pull_opened",
  "pull_merged",
  // What runs
  "outage_started",
  "outage_over",
  "main_failing",
  "main_passing",
  // Kaido itself
  "triage_run",
  "fixer_stopped",
  "reporter_flagged",
  "admin_added",
] as const
export type AdminEvent = (typeof ADMIN_EVENTS)[number]

export const isAdminEvent = (event: string): event is AdminEvent =>
  (ADMIN_EVENTS as readonly string[]).includes(event)

/** `AdminMail.event` of a daily summary. Not a choice among the events. */
export const DAILY = "daily"
