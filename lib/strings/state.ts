/** The six states of an issue or a pull request, and why it is in one. */

import type { Owner, Reason, StateName } from "@/lib/core/state/types"

export const STATE: Record<StateName, string> = {
  triage: "Triage",
  needs_you: "Needs you",
  fixing: "Fixing",
  waiting: "Waiting",
  on_hold: "On hold",
  done: "Done",
}

const NEEDS: Record<Owner, string> = {
  triage: "Triage needs you",
  fixer: "Fixer needs you",
}

/** The bold words: who asks belongs to them. */
export const stateTitle = (state: StateName, owner: Owner) =>
  state === "needs_you" ? NEEDS[owner] : STATE[state]

/** What follows them. A name or a number comes with it. */
export const REASON: Record<Reason, (what: string | null) => string | null> = {
  new: () => "new",
  soon: () => "starts soon",
  scheduled: () => "at the next run",
  unscheduled: () => "not started yet",
  no_model: () => "it is not set up",
  answered: () => "the reporter answered",
  reading: () => "reading",
  writing: () => "writing the question",
  choosing_app: () => "choosing the app",

  question: () => null,
  permission: () => "permission",
  session: () => "its session waits",
  access: () => "access",
  tool: () => "tool",
  app: () => "app",
  failed: () => "the fix failed",
  stopped: () => "the fix was stopped",
  no_pull_request: () => "no pull request",
  reopened: () => "opened again",
  merge: () => "merge",
  blocked_merge: () => "the merge is blocked",
  signed_out: () => "not signed in",
  no_app: () => "no app uses it",

  in_line: () => "in line",
  working: () => null,
  tests: (what) =>
    what ? `CI runs its checks, with ${what}` : "CI runs its checks",
  test_turn: () => "in line for CI",
  merge_turn: () => "in line to merge",
  merging: () => "merging",

  reporter: () => "for the reporter",
  issue: (what) => `for ${what ?? "another issue"}`,
  pull_request: (what) => `for ${what ?? "another pull request"}`,
  release: (what) => `for ${what ? `the release of ${what}` : "a release"}`,
  package: (what) => `for a new version of ${what ?? "a package"}`,
  machine: () => "for CI: a free machine to run its checks",
  fix_limit: (what) => `for a free fixer slot${what ? `: ${what}` : ""}`,
  cannot_start: () => "it cannot start yet",
  usage: () => "for new fixer usage",
  fixer_paused: (what) => `for the fixer, paused${what ? ` by ${what}` : ""}`,
  fixing_off: (what) =>
    `for fixing to be switched on${what ? ` for ${what}` : ""}`,
  update_age: () => "until the update is old enough",
  rule_time: () => "until the time your rule sets",
  update_bot: () => "for its bot to solve the conflicts",
  day_limit: () => "for room in the day’s runs",
  outside: () => "for something outside the code",
  author: () => "for its author",
  dependency: (what) => `for ${what ?? "something else"}`,
  draft: () => "still a draft",
  forge: () => "for the forge",
  next_run: () => "fixed, for its next run",
  may_pass: () => "it may pass by itself",

  held: (what) => (what ? `by ${what}` : null),

  fixed: () => "fixed",
  wont_fix: () => "won’t change",
  not_a_bug: () => "not a bug",
  spam: () => "spam",
  duplicate: (what) => (what ? `duplicate of ${what}` : "duplicate"),
  recovered: () => "works again",
  merged: () => "merged",
  closed: () => "closed",
  no_change: () => "nothing to change",
  reproduced: () => "the problem is confirmed",
  not_reproduced: () => "the problem did not show",
  checks_passed: () => "checks passed",
}

/** Of a repository that works on as many fixes as it may. */
export const fixLimit = (repo: string, places: number) =>
  `${repo} is at its limit of ${places} at once`

/** The pull request that one waits for. */
export const afterPull = (number: number) => `PR ${number}`

/** What it is tested and merged with. */
export const testedWith = (numbers: number[]): string | null =>
  numbers.length === 0
    ? null
    : numbers.length > 2
      ? `${numbers.length} others`
      : `PR ${numbers.join(" and ")}`

/** Said on a refusal. */
export const STATE_ERRORS = {
  withFixer:
    "The fixer has this issue, so triage does not look at it any more. Press Fix, or write to the fixer.",
  held: "The issue is on hold. Press Resume first.",
  pullHeld: "The pull request is on hold. Press Resume first.",
  closed: "The issue is closed. Reopen it first.",
  otherRepository: ({ prNumber }: { prNumber: number | null }) =>
    prNumber === null
      ? "The fixer works on this issue in another repository. Stop it first."
      : `This issue has pull request ${prNumber} in another repository. Merge or close that one first.`,
}

export const HOLD_WORDS = {
  held: "Put on hold",
  resumed: "Resumed",
  run: "On hold",
  runGoesOn: "Hold ended",
}

/** Where a fix ended and its issue is not solved. */
export const TRY_AGAIN = {
  question: "Try again?",
  itsBranch: "its branch",
  branch: (name: string) =>
    `The fixer pushed ${name} and opened no pull request. Fix opens one.`,
  ended: (failed: boolean, why: string) =>
    `The fix ${failed ? "failed" : "was stopped"}${why ? `: ${why}` : "."}`,
  reopened: "The issue was closed and is open again.",
  /** A merged fix that does not solve all of its issue. */
  rest: "Fix the rest too?",
  restIn: (repo: string) => `Fix the rest in ${repo}?`,
  /** The same after a sentence that names what is left. */
  restNamed: (left: string, repo: string | null) =>
    `${left} Fix that${repo ? ` in ${repo}` : ""} too?`,
  /** Only a person can do what is left: is it done? */
  stepDone: "Is the step that is left done now?",
  stepNamed: (left: string) => `${left} Is this done now?`,
  stepShort: "A fix is merged, and only a person can do what is left.",
  byHand: (what: string) =>
    `A fix is merged, and only a person can do what is left: ${what}`,
  /** Above the steps. */
  steps: "What is left for you to do",
  /** Whether a stored question is one of these. */
  asksRest: (question: string) =>
    /\bFix (?:that|the rest)(?: in \S+)?(?: too)?\?$/.test(question),
  /** Beside such a question that names it. */
  notAll: "A fix is merged that does not do all of this.",
  /** A session said that a part is left, and not which. */
  unnamed: "A part is left, and the fixer did not say which.",
  /** Why the rest is fixed in another repository, where nobody is asked. */
  goesOnIn: (repo: string, what: string) =>
    `A fix is merged, and the rest belongs in ${repo}. The fixer wrote: ${what}`,
  /** The setting that stands in the way. */
  notSetUp: (repo: string) =>
    `Fixing is off for ${repo}, or no app uses it: turn that on under Repositories.`,
  mayBeFiled: (numbers: number[]) =>
    `The fixer also filed ${numbers.map((number) => `#${number}`).join(", ")}, which may be the same.`,
  /** How such a run ended, in the issue's activity. */
  inPart: "Merged, the issue is not solved yet",
  open: (what: string) => `A fix is merged, and this is still open: ${what}`,
  needs: (repo: string, title: string) =>
    `The fix is merged and also needs a change in ${repo} that is not filed as an issue: ${title}`,
  unfiled: (count: number) =>
    count === 1
      ? "A problem that the fixer told of is not filed yet, see the issue."
      : `${count} problems that the fixer told of are not filed yet, see the issue.`,
  news: "The fixer found nothing to fix, and a report that it had not read came in.",
  /** In the timeline of a run that goes on. */
  goesOn: (by?: string) => (by ? `Tried again by ${by}` : "Tried again"),
}
