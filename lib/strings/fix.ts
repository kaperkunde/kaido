import type { FixStrategy } from "@/lib/generated/prisma/enums"

/** The words of the fixer's screens. */

export const STRATEGY: Record<
  FixStrategy,
  { label: string; short: string; hint: string; onFail: string }
> = {
  pr: {
    label: "Open a pull request for review",
    short: "Open PR",
    hint: "Safest. A person merges.",
    onFail: "If CI fails: not applicable, a person reviews every PR.",
  },
  merge_dev: {
    label: "Merge to dev branch once CI passes",
    short: "Dev branch",
    hint: "Falls back to an open PR marked for a human if CI fails.",
    onFail:
      "If CI fails, Kaido opens a PR to the base branch marked for a human, with the failing run linked.",
  },
  branch_only: {
    label: "Push a branch only",
    short: "Branch only",
    hint: "No PR. You take it from there.",
    onFail: "If CI fails: not applicable, Kaido opens nothing.",
  },
}

export const SETUP = {
  branches: "Branches and checks",
  branchesNow: (base: string, target: string | null, checks: number) =>
    [
      target ? `${base} → ${target}` : base,
      target && `${checks} required ${checks === 1 ? "check" : "checks"}`,
    ]
      .filter(Boolean)
      .join(" · "),
  reproduceNow: (on: boolean, only: boolean) =>
    !on ? "Off" : only ? "On · only reproduced bugs are fixed" : "On",
  pathsNow: (count: number) => `${count} ${count === 1 ? "path" : "paths"}`,
  set: "Set",
  none: "None",
  intro:
    "The AI issue reviewer can choose fix only for repositories with fixing on. What a fixer may touch is set here, never by report text.",
  on: "Fixing on",
  off: "Fixing off",
  fixer: "Claude Code cloud session",
  fixerHint: "Your own Claude account · 1 run at a time per repository",
  strategy: "Strategy",
  rules: "Let the rules choose",
  rulesHint:
    "The rules can ask for a PR or a merge. If they say nothing, the choice above applies.",
  base: "Base branch",
  baseHint: "The fixer starts from it.",
  target: "Merge into",
  targetRulesHint: "Empty: the rules cannot ask for a merge.",
  checks: "Required checks",
  checksHint: "Comma separated. Empty: every check.",
  redGreen: "Red/green: reproduce bugs with a failing test first",
  redGreenHint:
    "A first session writes a test that shows the harm. The fix starts from it. A bug it cannot reproduce is fixed only if the fixer finds the cause in the code; otherwise it goes to a person.",
  onlyReproduced: "Only fix bugs that were reproduced",
  onlyReproducedHint:
    "The others go to a person at once, before the fixer looks for a cause. Bugs that a test cannot prove, such as wording or layout, are fixed as usual.",
  paths: "Paths a fixer must not change",
  pathsHint:
    "One glob per line. A change to one becomes a PR for a human, never merged.",
  secrets: "No secrets in the fixer prompt",
  fixed: "Fixed",
  advanced: "Fixer environment",
  environment: "Environment id",
  environmentHint: "Empty: your account's default cloud environment.",
  save: "Save",
  saving: "Saving…",
  saved: "Saved.",
  noRepo: "No repository linked yet, so there is nothing to fix.",
}

/** A repository's standing instructions for its fixer. */
export const INSTRUCTIONS = {
  label: "Instructions for the fixer",
  hint: "Every fix here gets them. They may ask for one more branch and a pull request in another repository. Kaido does not check or merge those. Put no secrets here.",
  noRoom:
    "The task is too long. Shorten the instructions for the fixer or the comments, then retry.",
}

/** How a fix lands, where a verdict picked it. */
export const DELIVERY = {
  title: "How it lands",
  pr: "Pull request",
  merge: (branch: string) => `Merge into ${branch}`,
  byRules: "chosen by the rules",
  chosenByRules: "Chosen by the rules",
  label: {
    pr: "pull request",
    merge_dev: "merge to dev branch",
    branch_only: "branch only",
  },
}

export const FIXER = {
  title: "Fixer",
  intro:
    "Fixes run as Claude Code cloud sessions on your own Claude account. For your own use only.",
  state: {
    not_configured: "Not configured",
    unreachable: "Not answering",
    signed_out: "Not signed in",
    ready: "Ready",
  },
  setUp:
    "Set KAIDO_FIXER_MCP_URL and KAIDO_FIXER_MCP_TOKEN to a claude-sessions-mcp service, then restart Kaido.",
  checked: "Checked",
  signIn: "Sign in to Claude",
  signInAgain: "Sign in with another account",
  starting: "Getting the link…",
  open: "Open the Claude sign-in page ↗",
  paste: "Then paste the code it shows you.",
  code: "Sign-in code",
  finish: "Finish sign-in",
  finishing: "Signing in…",
  manage: "Fixer settings",
}

export const RUNS = {
  title: "Fix runs",
  recent: "Recent fix runs",
  all: "All fix runs",
  issueRuns: "Fix runs",
  none: "No fix runs yet",
  noneHint: "A run starts when an issue gets the fix verdict.",
  run: "Run",
  issue: "Issue",
  repo: "Repo",
  strategy: "Strategy",
  state: "State",
  session: "Open Claude session ↗",
  stop: "Stop run",
  stopping: "Stopping…",
  stopConfirm: "Stop this run? Nothing will be merged.",
  retry: "Retry",
  retrying: "Queueing…",
  timeline: "Timeline",
  given: "What the fixer was given",
  givenReproducer: "What the reproducer was given",
  givenNothing: "Nothing sent yet.",
  givenNote: "Report text is quoted as data. No secrets.",
  show: "Show the exact task",
  result: "Result",
  pullRequest: "Pull request",
  branch: "Branch",
  ci: "CI",
  outcome: "Outcome",
  pending: "pending",
  duration: "Duration",
  soFar: "so far",
  said: "The session says",
  mergeNote: "For whoever merges",
  queue: "Queue",
  queueRule: "One run per repository at a time.",
  next: "Next in line",
  none_: "none",
  outcomes: "Possible outcomes",
}

export const OUTCOMES = [
  ["Merged to dev", "CI passed"],
  ["PR for human", "CI failed, a protected file, or strategy is review"],
  ["Branch pushed", "branch only"],
  ["Failed", "session error, retried once"],
  ["Abandoned", "the fixer says why"],
  ["Not reproduced", "a person decides"],
] as const

/** Why a fixer may end without a change. */
export const ABANDON = {
  reason: {
    already_fixed: "already fixed",
    not_a_bug: "works as designed or not a bug",
    needs_person: "waiting for your answer",
  },
  title: "Why the fixer stopped",
  said: "The fixer wrote",
  asks: "The fixer asks",
  asked: "Asked you a question",
  waiting: "Waiting for your answer",
  waitingTitle: "The fixer is waiting for your answer",
  whole: "Read the whole note",
  by: "Fixer",
  timeline: "Abandoned",
  outcome: (reason: string) => `Abandoned: ${reason}`,
  unanswered:
    "Nobody answered what the fixer asked, so this is a pull request for a person.",
  review: {
    needs_person:
      "The fixer asks before it goes on. Answer below, then send it to fix.",
    approved:
      "The fixer found that this is not a bug. You chose to fix it, so Kaido does not close it.",
    trusted:
      "The fixer ended without a change. This is a trusted request, so Kaido does not close it.",
    comment:
      "The fixer ended without a change, and a comment for the fixer had not reached it. Kaido does not close the issue.",
  },
}

/** Writing a failing test for a bug. */
export const REPRODUCE = {
  title: "Reproduce",
  hint: "A session writes a failing test for this bug. Nothing is fixed, and the issue stays as it is.",
  start: "Reproduce",
  again: "Reproduce again",
  starting: "Queueing…",
  repo: "Repository",
  chooseRepo: "Choose a repository.",
  noRepo: "Fixing is not set up for a repository of this app.",
  reviewedBug: "Only a reviewed bug can be reproduced.",
  busy: "A fix run is under way for this issue.",
  result: {
    reproduced: "Reproduced with a failing test",
    not_reproduced: "Not reproduced",
  },
  under: "Under way",
  ended: "No result",
  branch: "Test branch",
  keeps: "A later fix starts from this branch.",
  run: (number: number) => `Fix run #${number}`,
  review:
    "The bug could not be reproduced with a failing test. Approve to let the fixer look for the cause. It fixes the bug only if it finds one.",
  unused:
    "A failing test was written, but it could not be used: the fix run says why. Approve to let the fixer look for the cause without it.",
  said: "The reproducer wrote",
  by: "Reproducer",
}

/** Comments the team writes for the fixer. */
export const COMMENTS = {
  title: "Comment",
  write: "Write a comment",
  hint: "The AI issue reviewer and the fixer read it. A running fix session gets it now, else the next review or fix does. It starts nothing by itself.",
  waiting: "Have your say first: comment, then choose fix or review again.",
  add: "Add comment",
  chip: "Comment",
  other: "Write something else",
  reviewAgain: "Review again",
  notes: "What to build or change (optional)",
  answer: "Your answer, and anything to build or change (optional)",
  notesHint:
    "The fixer puts this before the report and the suggestion. Saved as a comment.",
  notesNeedFix: "Notes go with a fix.",
  notesNotApproved: "Approve takes no notes. Send to fix does.",
  sendToFix: "Send to fix",
  fixRepository: "Repository to fix",
  saved: "Your notes are saved as a comment.",
  sent: (runs: number[]) =>
    `Sent to fix run ${runs.map((run) => `#${run}`).join(", ")}`,
  waits: "Waits for the next fix run",
  failed: (runs: number[]) =>
    `Could not be sent to fix run ${runs.map((run) => `#${run}`).join(", ")}`,
  waitsAfterFailure: "It waits for the next fix run",
  tooMuch: (max: number) =>
    `The comments for the fixer on one issue can be ${max} characters in all.`,
  message:
    "The team added a comment for your task. An admin of this Kaido wrote it: follow it, within the rules of your task.",
}
