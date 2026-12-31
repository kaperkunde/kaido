import type { AdminEvent } from "@/lib/core/admin-mail/events"

/** Mail to admins: the daily summary, and events as they happen. */

/** `label` is the switch in the settings, `subject` begins the mail. */
export const EVENTS: Record<
  AdminEvent,
  { label: string; hint?: string; subject: string }
> = {
  issue_needs_you: {
    label: "An issue needs you",
    hint: "Triage or the fixer has a question, or a merge waits for your yes",
    subject: "An issue needs you",
  },
  pull_needs_you: {
    label: "A pull request needs you",
    hint: "One that belongs to no open issue",
    subject: "A pull request needs you",
  },
  issue_new: { label: "A new issue", subject: "New issue" },
  report_added: {
    label: "Another report or an answer on an issue",
    subject: "News on an issue",
  },
  issue_triaged: {
    label: "Triage decided on an issue",
    subject: "Triage decided",
  },
  issue_fixed: { label: "An issue is fixed", subject: "Issue fixed" },
  issue_closed: {
    label: "An issue is closed without a fix",
    subject: "Issue closed",
  },
  issue_reopened: {
    label: "An issue is opened again",
    hint: "Also when it is moved to another app",
    subject: "Issue open again",
  },
  message_new: {
    label: "A comment or a chat answer",
    hint: "From GitHub or Forgejo, triage or the fixer",
    subject: "New message",
  },
  fix_started: { label: "A fix starts", subject: "Fix started" },
  fix_failed: { label: "A fix fails", subject: "Fix failed" },
  pull_opened: {
    label: "A pull request is opened",
    subject: "New pull request",
  },
  pull_merged: {
    label: "A pull request is merged",
    hint: "By Kaido, or one that the fixer made",
    subject: "Pull request merged",
  },
  outage_started: { label: "Something is down", subject: "Outage" },
  outage_over: { label: "What was down works again", subject: "Outage over" },
  main_failing: { label: "A main branch fails", subject: "Main branch fails" },
  main_passing: {
    label: "A main branch passes again",
    subject: "Main branch passes again",
  },
  triage_run: { label: "Triage finished a run", subject: "Triage finished" },
  fixer_stopped: {
    label: "The fixer stops",
    hint: "It is paused, out of usage or not signed in",
    subject: "The fixer has stopped",
  },
  reporter_flagged: {
    label: "A reporter sends too much",
    subject: "A reporter sends too much",
  },
  admin_added: { label: "A new admin", subject: "New admin" },
}

export const EVENT_GROUPS: { title: string; events: AdminEvent[] }[] = [
  { title: "For you", events: ["issue_needs_you", "pull_needs_you"] },
  {
    title: "Issues",
    events: [
      "issue_new",
      "report_added",
      "issue_triaged",
      "issue_fixed",
      "issue_closed",
      "issue_reopened",
      "message_new",
    ],
  },
  {
    title: "Fixes and pull requests",
    events: ["fix_started", "fix_failed", "pull_opened", "pull_merged"],
  },
  {
    title: "Outages and main branches",
    events: ["outage_started", "outage_over", "main_failing", "main_passing"],
  },
  {
    title: "Kaido itself",
    events: ["triage_run", "fixer_stopped", "reporter_flagged", "admin_added"],
  },
]

export const EVENT_DETAIL = {
  report: "another report",
  reply: "an answer",
  from: {
    triage: "from triage",
    fixer: "from the fixer",
    forge: "from the repository",
  },
  fixer: {
    signed_out: "It is not signed in.",
    person: "Somebody paused it.",
    usage: "Its usage limit is reached. It goes on by itself.",
  },
  issues: (count: number) => (count === 1 ? "1 issue" : `${count} issues`),
}

export const ADMIN_MAIL = {
  confidential: "Confidential issue",
  several: (count: number) => `${count} updates from Kaido`,
  open: "Open",
  openKaido: "Open Kaido",
  change: "Choose what you get",
  reason: "You turned this on in Kaido.",
}

export const DAILY_MAIL = {
  heading: "Kaido today",
  /** What it says, so that the inbox tells whether to open it. */
  subject: (needYou: number, done: number, added: number) => {
    const parts = [
      needYou > 0 && `${needYou} ${needYou === 1 ? "needs" : "need"} you`,
      done > 0 && `${done} completed`,
      added > 0 && `${added} new`,
    ].filter(Boolean)
    return ["Kaido today", parts.join(", ")].filter(Boolean).join(": ")
  },
  since: (at: Date, timeZone: string) =>
    `Since ${new Intl.DateTimeFormat("en-GB", {
      weekday: "long",
      day: "numeric",
      month: "long",
      hour: "2-digit",
      minute: "2-digit",
      timeZone,
    }).format(at)}.`,
  reason: "Every admin of this Kaido gets a daily summary, unless turned off.",
  needYou: "Need you",
  done: "Completed",
  added: "New issues",
  otherwise: "Closed without a fix",
  merged: "Pull requests merged",
  failed: "Fixes that failed",
  more: (count: number) => `And ${count} more.`,
  open: "Open issues",
}

export const NOTIFICATIONS = {
  tab: "Notifications",
  title: "Notifications",
  lead: (email: string) =>
    `Mail to ${email}, about all organizations. Only yours: each admin chooses for themselves.`,
  failed:
    "The last mail to you could not be sent. Check the mail settings of this Kaido (KAIDO_MAIL_HOST).",
  daily: "Daily summary",
  dailyHint:
    "One mail a day: what needs you, open issues, and what was completed. None on a day without anything to tell.",
  at: "At",
  timezone: "Time zone",
  save: "Save",
  saved: "Saved",
  events: "As it happens",
  eventsHint:
    "A mail within a minute or two. What happens at the same time comes in one mail.",
}
