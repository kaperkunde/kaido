/** The words of the review area: overview, issues, rules, notifications. */

export const REVIEWER = "AI issue reviewer"

const ALWAYS = "Always ask for review before fixing"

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
  {
    verdict: "hold",
    meaning:
      "Leave open, look again next run, or once the issue it depends on is solved",
  },
]

/** A hold that waits for another issue. */
export const HOLD = {
  until: (number: number) => `hold until #${number} is solved`,
  label: "Until this issue is solved (optional)",
  hint: "The number of an unsolved issue. Once it is solved or closed, this one is reviewed again by itself. Empty: with the next review.",
  unknown: (number: number) => `There is no issue #${number}.`,
  nothingToWaitFor: (number: number) =>
    `Nothing to wait for: #${number} is solved or closed, its app is archived, or it waits for this issue itself.`,
  mainBranch:
    "This issue cannot wait for another: Kaido closes it by itself once the branch passes.",
}

export const KEYLESS_APPROVAL =
  "A report here came without a key and from no confirmed address, so a fix needs your approval."

/** Why an issue waits when the reviewer's answers could not be used. */
export const UNANSWERED = `The ${REVIEWER} gave no answer that Kaido could use. Decide yourself, or have it reviewed again.`

export const NOTICES = {
  merged: (number: number) => `We added your report to issue #${number}.`,
  closed: {
    fixed: "This is fixed.",
    wont_fix: "We looked at this and will not be changing it.",
    not_a_bug: "We looked at this: it works as designed.",
    spam: "This was closed.",
    duplicate: "This was closed as a duplicate.",
    recovered: "This works again.",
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
  reason: (app: string) =>
    `You get this because you reported this to ${app} or follow it.`,
  answer: "Answer",
  status: "See the status",
}

/** Adding somebody who gets an issue's news. */
export const WATCH = {
  email: "Email address",
  add: "Add watcher",
  hint: "They get this issue’s updates by email from now on, without confirming. Check the address.",
  added: "Added. They get the updates from now on.",
  already: "That address already gets the updates.",
  badEmail: "That is not an email address.",
  blocked: "That address is blocked. Unblock it under Reporters first.",
  activity: "Added a watcher by email",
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
  nothingWaits: "Nothing waits for you.",
  choose: "Choose another",
  chooseTitle: "Choose another verdict",
  setVerdict: "Set verdict",
  apply: "Apply verdict",
  applying: "Applying…",
  applied: "Verdict applied.",
  applyHint: `Runs as if the ${REVIEWER} had decided it`,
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
    onArrival: "as issues come in",
  },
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
  onArrival: "Fix new issues as they come in",
  onArrivalHint: `The ${REVIEWER} looks at each new issue within about a minute, and what it wants fixed goes straight to the fixer. Your rules and "${ALWAYS}" still hold. Off: new issues wait for the schedule.`,
  fixFindings: "Fix what the fixer files itself",
  fixFindingsHint: `When the ${REVIEWER} wants such an issue fixed, the fix starts by itself if the fixer was working on a trusted report or one an app sent with its key. Your rules and "${ALWAYS}" still hold, and a change in another repository starts only where the fix setup lists that one. Off: each one waits for your approval.`,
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
  moreFilters: (on: number) =>
    on ? `More filters · ${on} on` : "More filters",
  allIssues: "All issues",
  otherIssues: "Not waiting for you",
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
  more: "More",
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
  noteSwitch: "Team note",
  replySwitch: "Reply to watchers",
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
  always: ALWAYS,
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

/** "in 5 hours". Never less than a minute. */
function inTime(at: Date, now: Date): string {
  const words = new Intl.RelativeTimeFormat("en-GB")
  const minutes = Math.max(
    1,
    Math.ceil((at.getTime() - now.getTime()) / 60_000),
  )
  if (minutes < 60) return words.format(minutes, "minute")
  const hours = Math.round(minutes / 60)
  return hours < 48
    ? words.format(hours, "hour")
    : words.format(Math.round(hours / 24), "day")
}

/** Running the reviewer from the Issues screen, and planning one run. */
export const NEXT = {
  /** Short, beside each other on a phone. The title says it in full. */
  arrival: "On arrival",
  run: "Run now",
  queued: (count: number) => `${count} queued`,
  next: "Next",
  none: "not planned",
  title: "Plan the next run",
  hint: `The ${REVIEWER} runs once at this time, on your own clock. Its schedule waits until then and goes on afterwards.`,
  onArrival: "New issues are still looked at as they come in.",
  at: "Start at",
  save: "Plan run",
  clear: "Clear",
  edit: "Edit schedule",
  planned: "Next run planned.",
  cleared: "Back to the schedule.",
  once: (at: Date, zone: string) =>
    `${new Intl.DateTimeFormat("en-GB", {
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: zone,
    }).format(at)} (${zone})`,
  past: "Choose a time that is still to come.",
  far: (days: number) => `Choose a time within ${days} days.`,
  off: "Scheduled work is off on this install (KAIDO_SCHEDULER).",
}

/** What happens with a new issue. */
export const PROGRESS = {
  running: "Being reviewed",
  soon: "Review about to start",
  scheduled: (at: Date, now: Date) => `Review ${inTime(at, now)}`,
  unscheduled: "Reviewed only when asked",
  off: "No review: no language model is set up",
  now: "Review now",
}

/** What kind of issue it is and, for a bug, how bad. */
export const TRIAGE = {
  edit: "Kind and severity",
  noKind: "Not rated",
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

/** Working through what waits for a person, without leaving the list. */
/** Kaido's own words on a card, where nobody else wrote them. */
export const CARD = {
  question: {
    fix: "May the fixer work on this?",
    hold: "What should happen with this?",
    close_fixed: "Is this fixed, so that it can be closed?",
    close_wont_fix: "May this be closed without a change?",
    close_not_a_bug: "Does this work as it should, so that it can be closed?",
    close_spam: "Is this spam?",
    ask_reporter: "May this question go to the reporter?",
    duplicate: "Is this the same as the other issue?",
    comment: "What should the fixer do?",
    merge: "May this be merged?",
    close_pull_request: "May this be closed without a merge?",
  },
  /** The fixer asked something, and it could not be put in a form. */
  unclear: {
    question:
      "The fixer stopped with a question that is in its note. What should it do?",
    answer: {
      answer: "Do what you would recommend",
      then: "The fixer goes on with the choice it would make itself.",
    },
  },
  preparing: "Kaido is writing down what it needs from you. One moment.",
  /** The button of an action, where a screen has nothing better. */
  action: {
    comment: "Answer",
    fix: "Fix",
    hold: "Hold",
    close_fixed: "Close as fixed",
    close_wont_fix: "Close as won’t change",
    close_not_a_bug: "Close as not a bug",
    close_spam: "Close as spam",
    ask_reporter: "Ask reporter",
    duplicate: "Close as a duplicate",
    merge: "Merge",
    close_pull_request: "Close the pull request",
  },
  details: "Reasoning, notes and reports",
  detailsHere: "Reasoning and notes",
  /** Where the reasoning stands above. */
  notes: "Notes and reports",
  notesHere: "Notes and new review",
  reasoning: "Why Kaido asks",
  other: "Another answer",
  send: "Send answer",
  image: (alt: string) => `[image${alt ? `: ${alt}` : ""}]`,
}

export const QUEUE = {
  title: "Waiting for you",
  open: (count: number) => `Decide ${count} waiting`,
  loading: "Loading…",
  report: (from: string) => `Report from ${from}`,
  approve: {
    fix: "Fix",
    merge: "Fix and merge",
    ask: "Ask reporter",
    hold: "Hold",
    holdFor: (n: number) => `Hold until #${n} is solved`,
    duplicate: (n: number) => `Merge into #${n}`,
    close: {
      fixed: "Close as fixed",
      wont_fix: "Close as won’t change",
      not_a_bug: "Close as not a bug",
      spam: "Close as spam",
      duplicate: "Close",
    },
  },
  effect: {
    merge: (branch: string) =>
      `Merges into ${branch} once checks pass, without a pull request to approve.`,
    pr: "Opens a pull request.",
    branch: "Only pushes a branch, without a pull request.",
    /** Where there are several. */
    where: (repo: string) => `In ${repo}.`,
    ask: "Sends this question to the reporter:",
    spam: "Closes it and counts against the reporter.",
  },
  confirmMerge: (branch: string) => `Confirm: merge into ${branch}`,
  cancel: "Cancel",
  comment: "Comment",
  otherDecision: "Other decision",
  more: "More",
  preparing: "Kaido is preparing the question.",
  unavailable: "Fixing is off for the suggested repository.",
  fixingOff: (app: string) => `Fixing is off for every repository of ${app}.`,
  fixSetup: "Fix setup",
  saveOnly: "Save only",
  sendReview: "Send back for a new review",
  commentHint:
    "The AI issue reviewer and the fixer read it. Reporters never see it.",
  save: "Save comment",
  repo: "Repository",
  chooseRepo: "Choose a repository",
  askedIn: (repo: string) => `Asked while fixing ${repo}.`,
  askedGone: "Fixing is off where it asked. Choose where to fix.",
  changed: "The suggestion changed. Look again before you approve.",
  saved: "Comment saved.",
  reviewed: "Reviewed again",
  done: {
    fix: "Fix queued",
    answer: "Answered",
    ask: "Question sent",
    hold: "On hold",
    close: "Closed",
    duplicate: "Closed as a duplicate",
    other: "Decided",
  },
  reopen: "Reopen",
  reopened: "Reopened. The next review looks at it.",
}
