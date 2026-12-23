/** The words of the review area: overview, issues, rules, notifications. */

export const REVIEWER = "AI issue reviewer"

/** The fixed verdict set, as screen 07 lists it. */
export const VERDICT_TABLE: readonly { verdict: string; meaning: string }[] = [
  {
    verdict: "fix",
    meaning:
      "Queue a fix run on a named repository. Offered only where fixing is set up",
  },
  { verdict: "ask", meaning: "Ask the reporter for more information" },
  { verdict: "close · fixed", meaning: "Already fixed" },
  { verdict: "close · wont_fix", meaning: "Valid, but we will not do it" },
  { verdict: "close · not_a_bug", meaning: "Works as designed" },
  { verdict: "close · spam", meaning: "Counts against the reporter" },
  { verdict: "duplicate", meaning: "Close it and point to another issue" },
  {
    verdict: "human review",
    meaning:
      "Suggest any verdict above and wait for you. You approve it or choose another",
  },
  { verdict: "hold", meaning: "Leave open, look again next run" },
]

export const NOTICES = {
  merged: (number: number) => `We added your report to issue #${number}.`,
  closed: {
    fixed: "This is fixed.",
    wont_fix: "We looked at this and will not be changing it.",
    not_a_bug: "We looked at this: it works as designed.",
    spam: "This was closed.",
    duplicate: "This was closed as a duplicate.",
  },
  fixStarted: "A fix for this is being worked on.",
  fixed: "A fix for this has been merged.",
}

export const MAIL = {
  subject: {
    question: "We have a question about your report",
    merged: "Your report was added to an issue",
    fix_started: "A fix is being worked on",
    fixed: "Your report was fixed",
    closed: "Your report was closed",
    reply: "A reply about your report",
  },
  heading: (number: number, app: string) => `Issue #${number} · ${app}`,
  reason: (app: string) => `You get this because you reported this to ${app}.`,
  answer: "Answer",
  status: "See the status",
}

export const UI = {
  overview: "Overview",
  issues: "Issues",
  rules: "Rules",
  noOrg: "Create your first organization",
  noApp: "Add your first app",
  start: "Get started",
  addApp: "Add app",
  summary: (apps: number, repos: number) =>
    `${apps} ${apps === 1 ? "app" : "apps"} · ${repos} ${repos === 1 ? "repository" : "repositories"}`,
  sendTest: "Send test report",
  waitingTitle: "Waiting for your review",
  waitingHint: `The ${REVIEWER} suggests a verdict. Approve it or choose another.`,
  nothingWaits: "Nothing waits for you.",
  approve: "Approve",
  choose: "Choose another",
  chooseTitle: "Choose another verdict",
  setVerdict: "Set verdict",
  apply: "Apply verdict",
  applyHint: `Runs as if the ${REVIEWER} had decided it`,
  suggests: "Suggests",
  askLabel: "ask the reporter",
  question: "Question for the reporter",
  otherNumber: "Issue number",
  duplicateOf: "duplicate of #…",
  counters: {
    newIssues: "New issues since yesterday",
    maybeDuplicates: "Maybe-duplicates",
    fixRuns: "Fix runs in progress",
    nextReview: "Next AI review",
    onDemand: "on demand",
  },
  recentFixRuns: "Recent fix runs",
  runNow: "Run now",
  runReviewer: `Run ${REVIEWER} now`,
  rerun: "Re-run AI review on this",
  reviewing: (count: number) =>
    count === 0
      ? "Nothing to review."
      : `Reviewing ${count} ${count === 1 ? "issue" : "issues"}…`,
  queued: (count: number) =>
    `${count} ${count === 1 ? "issue is" : "issues are"} queued.`,
  editSchedule: "Edit schedule",
  every: {
    manual: "Runs when you ask.",
    hourly: "Runs every hour",
    daily: "Runs nightly",
    weekly: "Runs weekly",
  },
  noModel: "No model is set up. Set KAIDO_LLM_PROVIDER, _API_KEY and _MODEL.",
  allApps: "All apps",
  total: (total: number, open: number) => `${total} issues · ${open} open`,
  showing: (shown: number, matching: number) =>
    `Showing ${shown} of ${matching}`,
  exportCsv: "Export CSV",
  waitingChip: (count: number) => `Waiting for review · ${count}`,
  search: "Search issues",
  filter: "Filter",
  newer: "← Newer",
  older: "Older →",
  noIssues: "No issues yet",
  noMatches: "No issues match",
  columns: {
    issue: "Issue",
    number: "#",
    channel: "Channel",
    status: "Status",
    verdict: "Latest verdict",
  },
  notDecided: "not decided",
  reports: (count: number) => `${count} ${count === 1 ? "report" : "reports"}`,
  watchers: (count: number) =>
    `${count} ${count === 1 ? "watcher" : "watchers"}`,
  opened: "opened",
  closeIssue: "Close issue",
  reopen: "Reopen",
  verdict: "Verdict",
  duplicate: (number: number) => `Duplicate of #${number}`,
  reportsTitle: "Reports",
  activity: "Activity",
  runs: "Runs",
  fixRuns: "Fix runs",
  watchersTitle: "Watchers",
  watchersLine: (
    w: {
      total: number
      webhook: number
      email: number
      forge: number
      none: number
    },
    host?: string,
  ) =>
    w.total === w.none
      ? "Nobody can be told about this one."
      : `${w.total - w.none} will be told when this is closed: ${[
          w.webhook && `${w.webhook} by webhook`,
          w.email && `${w.email} by email`,
          w.forge && `${w.forge} by ${host ? `${host} ` : ""}comment`,
          w.none && `${w.none} get no updates`,
        ]
          .filter(Boolean)
          .join(", ")}.`,
  autoMerged: (similarity: number) => `auto-merged at ${similarity.toFixed(2)}`,
  maybe: (similarity: number) => `maybe, ${similarity.toFixed(2)}`,
  reply: "Reply",
  note: "Note",
  aiReview: "AI review",
  noteSwitch: "Note · team only",
  replySwitch: "Reply · to watchers",
  writeNote: "Write a note",
  writeReply: "Write a reply",
  teamOnly: "Only your team sees it",
  sentNow: "Everyone watching gets this. It cannot be taken back.",
  addNote: "Add note",
  sendReply: "Send reply",
  teamOnlyShort: "team only",
  sentTo: (count: number) =>
    `sent to ${count} ${count === 1 ? "watcher" : "watchers"}`,
  orgRules: (name: string) => `Organization rules · ${name}`,
  orgRulesHint: "Applies to all apps",
  appRules: (name: string) => `App rules · ${name}`,
  appRulesHint: "Added to the organization’s rules",
  rulesHint:
    "Plain prose. Both sets apply. Where they conflict, the app’s rules win.",
  save: "Save",
  saved: "Saved",
  always: "Always ask for review before fixing",
  alwaysHint: "Every fix waits for your approval",
  verdicts: `Verdicts the ${REVIEWER} can give`,
  verdictsHint: "Fixed set. Cannot be changed",
  meaning: "Meaning",
  schedule: `${REVIEWER} schedule`,
  run: "Run",
  frequencies: {
    manual: "Only when asked",
    hourly: "Every hour",
    daily: "Every night",
    weekly: "Every week",
  },
  weekday: "On",
  weekdays: [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
  ],
  at: "At",
  timezone: "Time zone",
  model: "Model",
  defaultModel: "Default",
  waitingCount: (count: number) =>
    `${count} ${count === 1 ? "issue" : "issues"} waiting`,
  lastRun: "Last run",
  stillRunning: "Running…",
  decided: (count: number) => `${count} decided`,
  seeVerdicts: "See all verdicts",
  rulesLink: "Organization rules and schedule",
}

/** What kind of issue it is and, for a bug, how bad. */
export const TRIAGE = {
  kinds: {
    bug: "Bug",
    feature: "Feature",
    question: "Question",
    other: "Other",
  },
  severities: {
    S1: "S1 · down, data lost or people exposed",
    S2: "S2 · broken, no way around it",
    S3: "S3 · broken, with a way around it",
    S4: "S4 · small or cosmetic",
  },
  kind: "Kind",
  severity: "Severity",
  unrated: "Not rated",
  fromReview: "From the review",
  byHand: "Set by hand",
  save: "Save rating",
  bugOnly: "Only a bug has a severity.",
  badge: (severity: string) => `Severity ${severity}`,
  anySeverity: "Severity: any",
}
