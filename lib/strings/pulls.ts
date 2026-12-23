/** The words of the pull requests screen and its overview section. */

const many = (count: number, one: string, more: string) =>
  `${count} ${count === 1 ? one : more}`

export const PULLS = {
  title: "Pull requests",
  openCount: (count: number) => `${count} open`,
  none: "No open pull requests",
  noneMatch: "Nothing matches these filters",
  noRepos: "Connect a repository to see its pull requests here.",
  repository: "Repository",
  anyRepository: "Repository: all",
  openedByLabel: "Opened by",
  openedBy: {
    any: "Opened by: anyone",
    kaido: "Opened by: Kaido",
    people: "Opened by: people",
    bots: "Opened by: bots",
  },
  filter: "Filter",
  by: (who: string) => `by ${who}`,
  byKaido: "Opened by Kaido",
  into: (branch: string) => `into ${branch}`,
  draft: "Draft",
  checks: {
    passed: "Checks pass",
    failed: "Checks fail",
    running: "Checks run",
    none: "No checks",
    unknown: "Checks unknown",
  },
  conflicts: "Has conflicts",
  needsPerson: "Needs a person",
  issue: (number: number) => `Issue #${number}`,
  fixRun: (number: number) => `Fix run #${number}`,
  unreadable: "Its pull requests could not be read.",
  couldNotRead: (repo: string, why: string) =>
    `${repo} could not be read. ${why}`,
  showingFrom: "Showing what was read",
  notReadYet: (repos: number) =>
    `${many(repos, "repository is", "repositories are")} not read yet. This takes a minute.`,
  truncated: (repo: string) => `${repo} has too many to list them all.`,
  botsLine: (count: number) =>
    `${count} of them ${count === 1 ? "is" : "are"} from bots.`,
  all: "All pull requests",
  showing: (from: number, to: number, total: number) =>
    `Showing ${from} to ${to} of ${total}`,
  previous: "← Previous",
  next: "Next →",
  careOff: "Work on pull requests is off. Turn it on in Settings, Fixer.",
  noRun: "That run does not exist.",
  ended: "That run has ended.",
  busy: "It is being merged now.",
  run: "Run the fixer",
  running: "Looking…",
  started: (count: number) =>
    count === 0
      ? "Nothing for the fixer to do."
      : `The fixer takes up ${many(count, "pull request", "pull requests")}.`,
  notRead: (repos: string[]) => `Could not read ${repos.join(", ")}.`,
  note: "What the fixer wrote",
  details: "Details",
  runs: "Pull request runs",
  stop: "Stop run",
  stopping: "Stopping…",
  stopConfirm: "Stop this run? Nothing more is added or merged.",
  askedBy: (name: string) => `asked by ${name}`,
}

/** One run of the fixer on a pull request. */
export const PULL_RUN = {
  state: {
    queued: "Queued",
    starting: "Starting",
    running: "Fixing",
    blocked: "Needs you",
    checking: "Waiting for checks",
    merging: "Merging",
    merged: "Merged",
    passed: "Green",
    stopped: "Stopped",
    failed: "Failed",
    cancelled: "Cancelled",
  },
  green: "Checks pass. A person merges.",
  noChecks: "Commits added. No checks ran.",
  stillRed: "Checks still fail.",
  stillConflicts: "It still has conflicts.",
  noResult: "The checks did not finish in time.",
  leftAlone: "The fixer left it alone.",
  nothing: "The fixer pushed no commits.",
  refusedPush:
    "Nothing was added: the forge refused to move the branch forward.",
  protected: (files: string) =>
    `Nothing was added: it changes protected files: ${files}`,
  closed: "The pull request was closed.",
  draft: "The pull request became a draft.",
  rebased: "The base branch changed.",
  pushed: "Somebody else pushed to it.",
  fork: "It comes from a fork: the fixer does not work on those.",
  mergedByOther: "It was merged.",
  fine: "Nothing is wrong with it any more.",
  claimed: (run: number) => `Fix run #${run} is working on this one.`,
  fixingOff: "Fixing was turned off.",
  careOff: "Work on pull requests was turned off.",
  signedOut: "The fixer is not signed in to Claude.",
  noSession: "The session could not be started.",
  lost: "The session was lost.",
  tooLong: "The session ran too long.",
  stoppedBy: (name: string) => `Stopped by ${name}.`,
}

/** Settings, Fixer: what it does with open pull requests. */
export const PULL_RULE = {
  title: "Pull requests",
  on: "Fixer works on open pull requests",
  label: "Rule",
  hint: "Kaido picks ones with failing checks or conflicts, not drafts, from a branch in the same repository. The rule can narrow that, not widen it.",
  when: "Runs with the scheduled review, or from Pull requests. It adds commits and never merges.",
  repos: (names: string[]) =>
    names.length
      ? `Applies to ${names.join(", ")}.`
      : "No repository has fixing on, so nothing happens.",
  reset: "Reset to default",
  save: "Save",
  saved: "Saved.",
}
