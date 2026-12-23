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
  filters: "Filters",
  filter: "Filter",
  by: (who: string) => `by ${who}`,
  byKaido: "Opened by Kaido",
  into: (branch: string) => `into ${branch}`,
  draft: "Draft",
  checks: {
    passed: "Checks passed",
    failed: "Checks failed",
    running: "Checks running",
    held: "On hold",
    none: "No checks",
    unknown: "Checks unknown",
  },
  ready: "Ready to merge",
  readyCount: (count: number) => `${count} ready to merge`,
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
  noApp: (slug: string) => `There is no app ${slug}.`,
  appRuleOnly: "With an app, give its rule and nothing else.",
  noRun: "That run does not exist.",
  ended: "That run has ended.",
  busy: "It is being merged now.",
  run: "Run the fixer",
  capReached:
    "The rule has started its 10 runs for these 24 hours. It starts more later. Run the fixer and Merge still work.",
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

/** "build, test and 2 more". */
function named(names: string[]) {
  const shown = names.slice(0, 3).join(", ")
  return names.length > 3 ? `${shown} and ${names.length - 3} more` : shown
}

const within = (minutes: number) =>
  minutes > 1 ? `in ${minutes} minutes` : "within a minute or so"

/** Why a pull request is not ready to merge. */
export const WAITS = {
  draft: "Waits until it is no longer a draft",
  fixer: "Waits for the fixer",
  fixerAsks: "Waits for you: the fixer needs an answer",
  conflicts: (base: string) => `Waits for its conflicts with ${base} to go`,
  conflictsUnknown: "Waits for a look at conflicts",
  failed: (names: string[]) =>
    names.length ? `Waits for a fix: ${named(names)}` : "Waits for a fix",
  running: (names: string[]) =>
    names.length ? `Waits for ${named(names)}` : "Waits for its checks",
  held: "Waits until the update is old enough for Renovate",
  absent: (names: string[]) =>
    `Waits for checks that did not run: ${named(names)}`,
  unknown: "Its checks could not be read",
  none: "No checks ran, so you decide",
  review: {
    changes: "Waits for the changes a review asks for",
    required: "Waits for a review",
  },
  person: "Waits for you to look at it",
  rules: {
    blocked: "GitHub blocks it: a required review or check is missing",
    behind: "Waits for the newest changes of the branch it goes into",
  },
  /** Merge was pressed. */
  merging: "It is being merged.",
  fixerThenMerge: "The fixer works on it first. Then it merges.",
  thenMerge: (names: string[]) =>
    names.length
      ? `Merges once these have passed: ${named(names)}`
      : "Merges once its checks have passed",
  noChecksYet: (minutes: number) =>
    `No checks so far. Merges ${within(minutes)} unless one starts.`,
  passedSoFar: (minutes: number) =>
    `Checks passed. Merges ${within(minutes)} unless another one starts.`,
}

/** One run of the fixer on a pull request. */
export const PULL_RUN = {
  state: {
    queued: "Queued",
    starting: "Starting",
    running: "Fixing",
    blocked: "Needs you",
    checking: "Looking at checks",
    merging: "Merging",
    merged: "Merged",
    closed: "Closed",
    passed: "Green",
    stopped: "Stopped",
    failed: "Failed",
    cancelled: "Cancelled",
  },
  green: "Checks passed. A person merges.",
  goneSession: "The session could not go on. A new one starts.",
  toFixer: "Checks failed: the fixer gets it green first",
  notMerged: (why: string) => `Not merged. ${why}`,
  mergedInto: (branch: string) => `Merged into ${branch}.`,
  atRequest: (name: string) => `At the request of ${name}`,
  blocked: "GitHub blocks this merge: a required review or check is missing.",
  refusedMerge: (why: string) => `The forge refused the merge. ${why}`,
  noChecksMerge:
    "No checks ran, so Kaido did not merge. Press Merge to decide.",
  asked: "Merge asked",
  cancelledMerge: "Merge cancelled",
  cancelledBy: (name: string) => `Merge cancelled by ${name}.`,
  by: (name: string, mcp: boolean) => `by ${name}${mcp ? ", through MCP" : ""}`,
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
  shared:
    "Its branch is one that others merge into, so the fixer does not push to it.",
  missing: (names: string) => `Not green: these checks never ran: ${names}`,
  unknownChecks:
    "GitHub runs no checks while there are conflicts, so Kaido cannot tell which should have run. Look at the checks, then press Merge again.",
  tooLarge: "Nothing was added: the change is too large to check.",
  tooLargeAdded:
    "Its commits are on the branch, but the change is too large to check. Look at it before you merge.",
  protectedAdded: (files: string) =>
    `Its commits are on the branch and change protected files. Look before you merge: ${files}`,
  claimed: (run: number) => `Fix run #${run} is working on this one.`,
  fixingOff: "Fixing was turned off.",
  careOff: "Work on pull requests was turned off.",
  signedOut: "The fixer is not signed in to Claude.",
  noSession: "The session could not be started.",
  lost: "The session was lost.",
  tooLong: "The session ran too long.",
  stoppedBy: (name: string) => `Stopped by ${name}.`,
}

/** The fixer judges a pull request by the team's rule. */
export const JUDGE = {
  verdict: {
    merge: "Merges once checks pass",
    fix: "Gets it green, then merges",
    close: "Out of date: closes it",
    person: "Left for you",
  },
  byRule: "By the team's rule",
  fork: "It comes from a fork.",
  labelled: "It is labelled for a person to look at.",
  review: {
    changes: "A review asks for changes.",
    required: "It needs a review first.",
  },
  noChecks: "No checks ran on it.",
  blocked: "GitHub blocks it: a required review or check is missing.",
  ownFix: (run: number) =>
    `It is from fix run #${run}, which leaves the merge to a person.`,
  protected: (files: string) => `It changes protected files: ${files}`,
  tooLarge: "It is too large to check for protected files.",
  unseen: "It is not among the open pull requests Kaido could read.",
  off: "Merging and closing by itself was turned off.",
  closed: "Closed as out of date.",
  reopened: "Kaido closed it as out of date, and it was reopened.",
  notClosed: (why: string) => `Not closed. ${why}`,
  red: "Its checks fail.",
  refusedClose: (why: string) => `The forge refused to close it. ${why}`,
  /** On the pull request, which can be public: no word of the session's. */
  comment:
    "Closed as out of date, by the team's rule for open pull requests. Reopen it if that is wrong: Kaido then leaves it alone until it changes.",
}

/** Settings, Fixer: what it does with open pull requests. */
export const PULL_RULE = {
  standard: "The standard rule",
  own: "Your own",
  title: "Pull requests",
  on: "Fixer works on open pull requests",
  label: "Rule",
  hint: "Kaido picks ones with failing checks or conflicts, or all where it may merge and close: not drafts, from a branch in the same repository. The rule can narrow that, not widen it.",
  when: "Runs with the scheduled review, or from Pull requests. It adds commits, and merges or closes nothing unless you turn that on.",
  judge: "May merge and close by itself",
  judgeHint:
    "The fixer then judges each open pull request by the rule: merge it, get it green and merge it, close it as out of date, or leave it for you. Forks, protected files, missing reviews and failing checks always stay with you.",
  judgeAsk:
    "From now on pull requests are merged and closed without asking you, by the rule below. Read it first.",
  judgeOn: "Turn on",
  judgeNo: "Not now",
  appLabel: (app: string) => `Added for ${app}`,
  appHint: "Adds to the rule above, and wins where the two conflict.",
  appNone: "Nothing added",
  repos: (names: string[]) =>
    names.length
      ? `Applies to ${names.join(", ")}.`
      : "No repository has fixing on, so nothing happens.",
  reset: "Reset to default",
  save: "Save",
  saved: "Saved.",
}

/** The Merge button on a pull request. */
export const MERGE = {
  button: "Merge",
  merging: "Merging…",
  confirm: "Merge",
  fixAndMerge: "Fix, then merge",
  whenGreen: "Merge when green",
  close: "Not now",
  cancel: "Cancel merge",
  cancelling: "Cancelling…",
  draft: "A draft cannot be merged.",
  noRepo: "That repository does not exist.",
  github: "Merging needs a GitHub repository.",
  merged: "It is merged already.",
  changed: "It changed since you looked. Look at it again, then press again.",
  older: "The fixer is working on an older commit of it. Stop that run first.",
  again: "It changed meanwhile. Press again.",
  nothingWaits: "No merge is waiting.",
  fork: "It comes from a fork, so the fixer does not work on it. It can be merged once it is green.",
  fixingOff: (repo: string) =>
    `Fixing is off for ${repo}, so the fixer cannot get it green. It can be merged once it is.`,
  shared:
    "Its branch is one that others merge into, so the fixer does not work on it. It can be merged once it is green.",
  confirmFix:
    "Checks fail or there are conflicts. Confirm that the fixer gets it green and then merges (fix).",
  confirmWorking:
    "The fixer is working on it. Confirm that it merges once green (fix).",
  confirmMissing: (names: string) =>
    `These checks never ran on it: ${names}. Confirm that you merge without them (acceptMissing).`,
  mergeWithout: "Merge without them",
  confirmNoChecks:
    "There are no checks on it. Confirm that you merge without (acceptNoChecks).",
  recent: "Recently merged or closed",
  /** What is asked before a press counts. */
  ask: {
    target: (title: string, repo: string, number: number, base: string) =>
      `“${title}” (${repo} #${number}) into ${base}.`,
    green:
      "Checks passed. Kaido makes sure that no more start, then merges. This can take a few minutes.",
    none: "It has no checks. Kaido merges without them. After a push in the last 2 minutes it first waits for one to start.",
    fix: "The fixer first gets it green. It then merges without asking again.",
    working:
      "The fixer is working on it. Merge once green, without asking again?",
    missing: (names: string) =>
      `These checks never ran on it: ${names}. Kaido waits for the rest, then merges without them.`,
    conflicts:
      "With conflicts, it may ask you to press Merge once more after the fix.",
    noneFix:
      "If it conflicts, the fixer goes first and adds commits. If they have no checks, nothing is merged and you are asked again.",
    wait: "Checks are still running. It merges once they pass.",
    look: "Kaido looks at its checks and conflicts first. It merges once they are fine.",
    required: (names: string) =>
      `These required checks have not started on it: ${names}. It merges once they pass. Kaido waits an hour at most.`,
    held: "Renovate holds this update until it is old enough. Kaido waits an hour at most, then you press again.",
    waitFix:
      "If they fail, the fixer gets it green first, and it then merges without asking again.",
    waitStop: "If they fail, nothing is merged.",
  },
}
