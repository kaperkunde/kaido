/**
 * The words of triage: overview, issues, rules, notifications. Triage decides
 * what happens with an issue; what the fixer does then has its words in fix.ts.
 */

export const TRIAGE_STAGE = "Triage"

const ALWAYS = "Always ask before fixing"

/** A decision, where a person reads it. */
export const VERDICT = {
  fix: (repo?: string | null) => (repo ? `fix → ${repo}` : "fix"),
  ask: "ask the reporter",
  close: {
    fixed: "close as fixed",
    wont_fix: "close as won’t change",
    not_a_bug: "close as not a bug",
    spam: "close as spam",
    duplicate: "close as a duplicate",
    recovered: "close as recovered",
  },
  closeAlone: "close",
  duplicate: (number?: number | null, reopens = false) =>
    number
      ? `duplicate of #${number}${reopens ? ", which opens again" : ""}`
      : "duplicate",
  human_review: "needs a decision",
  hold: "hold",
}

/** What triage can decide, as screen 07 lists it. */
export const VERDICT_TABLE: readonly { verdict: string; meaning: string }[] = [
  {
    verdict: VERDICT.fix(),
    meaning: "Hand it to the fixer. Only where fixing is set up",
  },
  { verdict: VERDICT.ask, meaning: "Ask for more information" },
  { verdict: VERDICT.close.fixed, meaning: "Already fixed" },
  { verdict: VERDICT.close.wont_fix, meaning: "Valid, but you will not do it" },
  { verdict: VERDICT.close.not_a_bug, meaning: "Works as it should" },
  { verdict: VERDICT.close.spam, meaning: "Counts against the reporter" },
  {
    verdict: VERDICT.duplicate(),
    meaning:
      "Close it and point to another issue. One that was closed but is not solved opens again",
  },
  {
    verdict: VERDICT.human_review,
    meaning: "Suggest one of these and leave the choice to you",
  },
  {
    verdict: VERDICT.hold,
    meaning:
      "Leave it open and look again next time, or once the issue it waits for is solved",
  },
]

/** A duplicate of a closed issue that is not solved. */
export const REOPEN = {
  reopened: (number: number) => `Opened again: #${number} is about the same`,
  /** Why a person decides. Two sentences: a card has room for no more. */
  asks: (
    issue: {
      number: number
      title: string
      closeReason: keyof typeof VERDICT.close | null
    },
    why: "person" | "unmerged" | "trusted" | "finding",
  ) => {
    const closed = issue.closeReason
      ? VERDICT.close[issue.closeReason].replace("close", "closed")
      : "closed"
    const because = {
      person: `${closed} by a person`,
      unmerged: `${closed} while its fix was not merged`,
      trusted: `${closed}, and it is a trusted request that somebody else reports now`,
      finding: `${closed}, and it is a trusted request that the fixer reports now`,
    }[why]
    return `#${issue.number} was ${because}, so a person decides whether it opens again. It is about “${issue.title}”.`
  },
  kaidos: (number: number) =>
    `#${number} cannot be opened again for this: Kaido opens and closes issues about an outage or a main branch by itself.`,
}

/** A hold that waits for another issue. */
export const HOLD = {
  until: (number: number) => `hold until #${number} is solved`,
  label: "Until this issue is solved (optional)",
  hint: "The number of an unsolved issue. Once it is solved or closed, this one is triaged again by itself. Empty: next time triage runs.",
  unknown: (number: number) => `There is no issue #${number}.`,
  nothingToWaitFor: (number: number) =>
    `Nothing to wait for: #${number} is solved or closed, its app is archived, or it waits for this issue itself.`,
  untilPull: (repo: string, number: number) =>
    `hold until ${repo} PR ${number} is merged`,
  oneOnly: "Name an issue or a pull request to wait for, not both.",
  unknownRepo: (repo: string) =>
    `There is no GitHub repository ${repo} in this organization, or several have that name. Write it as owner/name.`,
  unknownPull: (repo: string, number: number) =>
    `There is no pull request ${number} in ${repo}.`,
  pullIsOver: (repo: string, number: number) =>
    `Nothing to wait for: pull request ${number} in ${repo} is merged or closed, or it is the fix of this issue or of one that waits for it.`,
  fixerElsewhere:
    "The fixer has a session for this issue, and that can wait only for a pull request in its own repository. Stop the fix first, or wait for an issue.",
  mainBranch:
    "This issue cannot wait for another: Kaido closes it by itself once the branch passes.",
}

export const KEYLESS_APPROVAL =
  "Nobody has confirmed who sent one of these reports, so a fix needs your approval."

/** Why a fix waits (`Organization.askUntrusted`). */
export const UNTRUSTED_APPROVAL =
  "Somebody who isn’t trusted has a word in this, so a fix needs your approval."

export const TRIAGE_OFF = "No language model is configured (KAIDO_LLM_*)."

/** Triage by sessions of the fixer's providers (`Organization.triageBy`). */
export const BY_SESSION = {
  noProvider:
    "Triage is set to sessions, and no session provider is connected. Connect one under Settings > Fixer, or let the AI model do it.",
  noRepo:
    "Triage is set to sessions, and they start in a repository on GitHub. Add one first, or let the AI model do it.",
  /** Why an issue waits that only the model may read (`review/who-reads.ts`). */
  noModel:
    "Somebody who isn’t trusted has a word in this, so no session may read it, and no AI model is set up (KAIDO_LLM_*). Decide yourself, or set one up.",
  /** The session's name at its provider. */
  title: (issue: number) => `Triage of issue #${issue}`,
  noStart: "No session started.",
  tooLong: "The issue is too long for this session provider.",
  lost: "Its session is gone.",
  tooSlow: "Its session took too long.",
  keepsChanging: "The issue changed each time while a session read it.",
  /** To the session. */
  declined:
    "Kaido does not allow that, and you do not need it: your task is only to judge the issue from what it says. Give your verdict now.",
  asked: "you asked a question, and nobody can answer it",
  noVerdict: "your last message has no verdict",
} as const

/** Why an issue waits when the model's answers could not be used. */
export const UNANSWERED =
  "Triage came to no usable answer. Decide yourself, or run triage on it again."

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
  chooseTitle: "Decide what happens",
  setVerdict: "Decide",
  apply: "Apply decision",
  applying: "Applying…",
  applied: "Decision applied.",
  applyHint:
    "This replaces what triage decided or suggests, and takes effect at once.",
  question: "Question for the reporter",
  otherNumber: "Issue number",
  duplicateOf: "duplicate of another issue",
  counters: {
    newIssues: "New issues since yesterday",
    maybeDuplicates: "Possible duplicates",
    fixRuns: "Fix runs in progress",
    nextReview: "Next triage",
    onDemand: "on demand",
    onArrival: "as issues come in",
  },
  runNow: "Run now",
  runReviewer: "Run triage now",
  rerun: "Triage again",
  reviewing: (count: number) =>
    count === 0
      ? "Nothing to triage."
      : `Triaging ${count} ${count === 1 ? "issue" : "issues"}…`,
  queued: (count: number) =>
    `${count} ${count === 1 ? "issue waits" : "issues wait"} for triage.`,
  editSchedule: "Edit schedule",
  onArrival: "Triage new issues as they come in",
  onArrivalNow: "New issues are triaged as they come in.",
  onArrivalHint: `Each new issue is triaged within about a minute. If triage decides on a fix, the fixer starts, unless your rules or a setting to ask first say otherwise. Off: new issues wait for the schedule.`,
  fixFindings: "Fix what the fixer files itself",
  fixFindingsHint: `If triage decides to fix such an issue, the fix starts by itself, but only if the fixer was working on a trusted report or, with the switch above off, one an app sent with its key. Your rules and “${ALWAYS}” still hold. That includes what it finds in another repository. A change that its own fix needs there starts only for a repository of the same app, or one that the fix setup lists. Off: each fix waits for your approval.`,
  askUntrusted: "Ask before fixing reports from people who aren’t trusted",
  askUntrustedHint:
    "Triage still recommends, and you press Fix. Requests by admins and trusted requesters start by themselves.",
  every: {
    manual: "Runs when you ask",
    hourly: "Runs every hour",
    daily: "Runs nightly",
    weekly: "Runs weekly",
  },
  noModel:
    "Triage is off: no AI model is set up. Set KAIDO_LLM_PROVIDER, KAIDO_LLM_API_KEY and KAIDO_LLM_MODEL.",
  allApps: "All apps",
  total: (total: number, open: number) => `${total} issues · ${open} not done`,
  showing: (shown: number, matching: number) =>
    `Showing ${shown} of ${matching}`,
  exportCsv: "Export CSV",
  waitingChip: (count: number) => `Waiting for you · ${count}`,
  search: "Search issues",
  filter: "Filter",
  moreFilters: (on: number) =>
    on ? `More filters · ${on} on` : "More filters",
  allIssues: "All issues",
  notDone: "State: not done",
  anyState: "State: all",
  maybeSame: (number: number) => `Possible duplicate of #${number}`,
  otherIssues: "Other issues",
  newer: "← Newer",
  older: "Older →",
  noIssues: "No issues yet",
  noMatches: "No issues match",
  columns: {
    issue: "Issue",
    number: "#",
    channel: "Channel",
    status: "Status",
    verdict: "Triage",
  },
  notDecided: "not triaged",
  reports: (count: number) => `${count} ${count === 1 ? "report" : "reports"}`,
  watchers: (count: number) =>
    `${count} ${count === 1 ? "watcher" : "watchers"}`,
  opened: "opened",
  closeIssue: "Close issue",
  more: "More",
  reopen: "Reopen",
  verdict: "Triage",
  anyVerdict: "Triage: any",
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
  autoMerged: (similarity: number) =>
    `added automatically, similarity ${similarity.toFixed(2)}`,
  maybe: (similarity: number) =>
    `possible duplicate, similarity ${similarity.toFixed(2)}`,
  reply: "Reply",
  note: "Note",
  aiReview: TRIAGE_STAGE,
  teamOnlyShort: "team only",
  sentTo: (count: number) =>
    `sent to ${count} ${count === 1 ? "watcher" : "watchers"}`,
  orgRules: (name: string) => `Organization rules · ${name}`,
  orgRulesHint: "Applies to all apps",
  appRules: (name: string) => `App rules · ${name}`,
  appRulesHint: "Added to the organization’s rules",
  rulesHint:
    "Say in your own words how triage should decide. Both sets apply. Where they conflict, the app’s rules win.",
  save: "Save",
  saved: "Saved",
  always: ALWAYS,
  alwaysHint: "Every fix waits for your approval",
  verdicts: "What triage can decide",
  verdictsHint: "Your rules choose among these",
  meaning: "Meaning",
  schedule: "Triage schedule",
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
  by: "Done by",
  bys: {
    api: "The AI model",
    sessions: "Sessions, as the fixer uses",
  },
  bySessionsHint:
    "A session of whichever provider is next judges each issue. It waits in the same queue as the fixes and takes one of a repository’s places. Only what trusted people wrote goes to a session, as that can write to a repository. The AI model judges the rest. If none is set up, those wait for you.",
  oneInLine: "It is in line for a session.",
  sessions: "Triage by sessions",
  sessionStates: {
    queued: "In line",
    starting: "Starting",
    running: "At work",
    done: "Decided",
    failed: "Failed",
    cancelled: "Not needed any more",
  },
  model: "Model",
  defaultModel: "Default",
  waitingCount: (count: number) =>
    `${count} ${count === 1 ? "issue" : "issues"} waiting`,
  lastRun: "Last run",
  stillRunning: "Running…",
  decided: (count: number) => `${count} decided`,
  seeVerdicts: "See all issues",
  rulesLink: "Organization rules and schedule",
}

/** Running triage from the Issues screen, and planning one run. */
export const NEXT = {
  /** Short, beside each other on a phone. The title says it in full. */
  arrival: "On arrival",
  run: "Run now",
  queued: (count: number) => `${count} queued`,
  next: "Next",
  none: "not planned",
  title: "Plan the next triage",
  hint: "Triage runs once at this time, in your time zone. Its schedule waits until then and goes on afterwards.",
  onArrival: "New issues are still triaged as they come in.",
  at: "Start at",
  save: "Plan triage",
  clear: "Clear",
  edit: "Edit schedule",
  planned: "Next triage planned.",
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
  fromReview: "From triage",
  byHand: "Set by hand",
  save: "Save rating",
  bugOnly: "Only a bug has a severity.",
  badge: (severity: string) => `Severity ${severity}`,
  anySeverity: "Severity: any",
}

/** Kaido's own words on a card, where nobody else wrote them. */
export const CARD = {
  /** Which of the two needs the person. */
  stage: { triage: TRIAGE_STAGE, fixing: "Fixing" },
  question: {
    fix: "Fix this?",
    hold: "Put this on hold?",
    close_fixed: "Close this as fixed?",
    close_wont_fix: "Close this without a change?",
    close_not_a_bug: "Close this, as it works as it should?",
    close_spam: "Close this as spam?",
    ask_reporter: "Ask the reporter this?",
    duplicate: "Is this the same as the other issue?",
    comment: "Go on with what the fixer thinks best?",
    merge: "Merge this?",
    close_pull_request: "Close this without merging?",
  },
  /** The fixer asked something, and it could not be put in a form. */
  unclear: {
    question: "Go on with what the fixer thinks best?",
    answer: { answer: "Do what you recommend" },
  },
  preparing: "Kaido is preparing the question.",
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
  /** Where the reasoning stands above. */
  notes: "Notes and reports",
  reasoning: "Why Kaido asks",
  other: "Another answer",
  send: "Send answer",
  image: (alt: string) => `[image${alt ? `: ${alt}` : ""}]`,
}

/** Working through what waits for a person, without leaving the list. */
export const QUEUE = {
  title: "Needs you",
  count: (total: number) =>
    `${total} ${total === 1 ? "issue needs" : "issues need"} you`,
  all: "All issues",
  moreNeedYou: (count: number) =>
    `${count} more ${count === 1 ? "issue needs" : "issues need"} you`,
  shown: (shown: number, total: number) =>
    `The oldest ${shown} of ${total}. The others follow once these are decided.`,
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
  more: "More",
  preparing: "Kaido is preparing the question.",
  unavailable: "Fixing is off for the suggested repository.",
  fixingOff: (app: string) => `Fixing is off for every repository of ${app}.`,
  fixSetup: "Fix setup",
  saveOnly: "Save only",
  save: "Save comment",
  repo: "Repository",
  chooseRepo: "Choose a repository",
  changed: "The suggestion changed. Look again before you approve.",
  saved: "Comment saved.",
  reviewed: "Triaged again",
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
  reopened: "Reopened. It waits for the next triage.",
}

/** An issue that goes to another repository's app, with its fix. */
export const MOVE = {
  pullOpen:
    "Its pull request is open. Merge or close that one before the issue moves.",
  closed: "The issue is closed. Reopen it first.",
  nowhere:
    "Choose a GitHub repository used by an active app in this organization.",
  off: (repo: string) => `Fixing is off for ${repo}.`,
  here: (repo: string) => `Start a new fix in ${repo}.`,
  choose: "Choose a repository",
  move: "Move and fix",
  setup: "Fixing settings",
  noWords:
    "Reports of this app’s own users stay here, and Kaido has no words of its own for the other app yet. Press Triage first.",
  /** Before it leaves a private repository. */
  mayBePublic: (repo: string) =>
    `This comes from private work, and ${repo} may be public. The fixer is told to copy nothing from the issue, but Kaido cannot check that.`,
  from: (number: number, by: string) =>
    `Moved here from issue #${number} by ${by}.`,
  reason: (app: string) => `Moved from ${app}: it is fixed here.`,
  waits: (number: number, app: string) =>
    `The fix is made in ${app}, as #${number}.`,
}
