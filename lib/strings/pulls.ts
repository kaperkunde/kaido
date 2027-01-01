import type { CloseReason } from "@/lib/generated/prisma/enums"

import { MACHINE, OUTSIDE } from "./fix"

/** The words of the pull requests screen and its overview section. */

const many = (count: number, one: string, more: string) =>
  `${count} ${count === 1 ? one : more}`

const baseName = (file: string) => file.split("/").at(-1) ?? file

/** Each file once, by its own name where that tells them apart. */
function fileNames(files: string[]): string {
  const unique = [...new Set(files)]
  return unique
    .map((file) =>
      unique.filter((other) => baseName(other) === baseName(file)).length > 1
        ? file
        : baseName(file),
    )
    .join(", ")
}

/** The reason alone: no marks of Markdown, and no names it starts with. */
function withoutNames(why: string, files: string[]): string {
  // The longest first: a path ends in its file's name.
  const names = files
    .flatMap((file) => [file, baseName(file)])
    .sort((a, b) => b.length - a.length)
  let rest = why.replaceAll("`", "").trim()
  for (;;) {
    const name = names.find(
      (one) =>
        rest.startsWith(one) &&
        !/^(?:[\w/-]|\.\w)/.test(rest.slice(one.length)),
    )
    if (!name) return rest
    rest = rest
      .slice(name.length)
      .replace(/^\s*(?:[:,;–—-]\s*)?(?:and\s+(?=[\w.]*[./]))?/, "")
  }
}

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
    cancelled: "Checks cancelled",
    none: "No checks",
    unknown: "Checks unknown",
  },
  ready: "Ready to merge",
  readyCount: (count: number) => `${count} ready to merge`,
  needYou: (count: number) => `Needs you (${count})`,
  /** In place of "open" while only those are shown. */
  needYouCount: (count: number) =>
    `${count} ${count === 1 ? "needs" : "need"} you`,
  /** Shows more than those that need you. */
  showAll: "Show all",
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
  capReached: (used: number, limit: number, next: string | null) =>
    `The rule has started ${used} of ${limit} runs in the last 24 hours.${next ? ` Another slot opens at ${new Date(next).toUTCString()}.` : ""} Run the fixer and Merge still work.`,
  running: "Looking…",
  started: (count: number) =>
    count === 0
      ? "Nothing for the fixer to do."
      : `The fixer takes up ${many(count, "pull request", "pull requests")}.`,
  notRead: (repos: string[]) => `Could not read ${repos.join(", ")}.`,
  note: "What the fixer wrote",
  /** Below the buttons. */
  about: "The pull request",
  onForge: (forge: string) => `On ${forge}`,
  background: "Background: what the fixer did",
  /** `why` is in the fixer's words, and often starts with the file's name. */
  protected: (files: string[], why: string | null) => {
    const reason = why && withoutNames(why, files)
    return `Changes ${fileNames(files)} (protected)${reason ? `: ${reason}` : "."}`
  },
  /** On a card, where the files do not fit. */
  protectedShort: "It changes protected files.",
  beyondShort: "The fixer also changed files that had no conflict.",
  /** The same where not all of them are protected. */
  changes: (files: string[], why: string) =>
    `Changes ${fileNames(files)}: ${withoutNames(why, files)}`,
  more: "More",
  less: "Less",
  working: "One moment…",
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

const ended = (text: string) => (/[.!?…:]$/.test(text) ? text : `${text}.`)

const within = (minutes: number) =>
  minutes > 1 ? `in ${minutes} minutes` : "within a minute or so"

/** Why one is still a draft. The words of its description are untrusted. */
export const DRAFT = {
  title: "Why it is a draft",
  names: named,
  waits: (names: string, open: boolean) =>
    `It is a draft that waits for ${names}${open ? ", still open" : ""}.`,
  stacked: (name: string) =>
    `It is a draft that builds on ${name}, which is still open.`,
  over: (names: string) =>
    `It is a draft, and what it waited for is no longer open: ${names}.`,
  author: "It is a draft, and its author still has work to do.",
  review: "It is a draft, and a review asks its author for changes.",
  is: "It is a draft.",
  silent: "It is a draft, and its description does not say why.",
  unread: "It is a draft, and its description has not been read yet.",
  says: (text: string) => `Its description says: ${ended(text)}`,
  next: (text: string) => `Next: ${ended(text)}`,
  needs: "Waits for",
  open: "Open",
  closed: "No longer open",
  unknown: "Not tracked here",
  after: "Next",
  description: "Its description",
  empty: "It has no description.",
}

/** Why a pull request is not ready to merge. */
export const WAITS = {
  fixer: "Waits for the fixer",
  fixerAsks: "Waits for you: the fixer needs an answer",
  /** The merge is wanted, and something only a person can solve is in the way. */
  you: "Waits for you",
  /** An issue the fixer filed about what stopped it. */
  issue: "Waits for an issue the fixer filed. Then the fixer goes on by itself",
  issueThenMerge:
    "Waits for an issue the fixer filed. Then the fixer goes on, and it merges",
  close: "Waits for you: the fixer says that it can be closed",
  /** A fix run has its branch. */
  fixAsks: (run: number) => `Waits for you: fix run #${run} needs an answer`,
  fixThenMerge: (run: number) =>
    `Fix run #${run} works on it first. Then it merges.`,
  mergesItself: "Merges by itself once the checks are in",
  fixesAndMerges: "The fixer works on it. Then it merges by itself.",
  /** `why`: what came of the fixer's try at them. */
  conflicts: (base: string, why?: string | null) =>
    `Waits for its conflicts with ${base} to go${why ? `. ${why}` : ""}`,
  /** Nobody is asked about them. */
  solves: (base: string) =>
    `Its conflicts with ${base} get solved first, without you`,
  solvesAfter: (base: string, number: number) =>
    `Its conflicts with ${base} get solved once pull request ${number}, which changes the same files, is merged or closed`,
  conflictsUnknown: "Waits for a look at conflicts",
  failed: (names: string[]) =>
    names.length ? `Waits for a fix: ${named(names)}` : "Waits for a fix",
  /** A bot's update that fails. Nobody is asked about it. */
  updates: "The fixer finds out why it fails, without you",
  /** A bot's update that passed, where Kaido may merge. Nobody is asked yet. */
  judges: "The fixer judges it by the rule, without you",
  /** By the rule only time is in the way, and then it is judged again. */
  rests:
    "Only has to wait, by the team's rule. Then the fixer judges it again, without you",
  sameUpdate: (number: number) =>
    `Pull request ${number} makes the same update. This one waits for it`,
  running: (names: string[]) =>
    names.length ? `Waits for ${named(names)}` : "Waits for its checks",
  held: "Waits until the update is old enough for Renovate",
  heldThenMerge:
    "Once the update is old enough for Renovate, it merges by itself",
  /** `again`: Kaido starts them by itself, else once Merge is pressed. */
  cancelled: (names: string[], again: boolean) =>
    `${names.length ? `Cancelled before they were done: ${named(names)}` : "Its checks were cancelled before they were done"}. ${again ? "Kaido runs them again." : "Press Merge and Kaido runs them again."}`,
  absent: (names: string[]) =>
    `Waits for checks that did not run: ${named(names)}`,
  unknown: "Its checks could not be read",
  none: "No checks ran, so you decide",
  /** A bot's release, whose checks GitHub holds. Nobody is asked about it. */
  starts: "Kaido starts its checks",
  review: {
    changes: "Waits for the changes a review asks for",
    required: "Waits for a review",
  },
  person: "Waits for you to look at it",
  /** Kaido's opinion on it. */
  looking: "Being looked at",
  fixFirst: "Waits for you: something has to be put right first",
  rules: {
    blocked: "GitHub blocks it: a required review or check is missing",
    behind: "Waits for the newest changes of the branch it goes into",
  },
  /** Merge was pressed. */
  merging: "It is being merged.",
  fixerThenMerge: "The fixer works on it first. Then it merges.",
  /** Its change to protected files is another one since Merge was pressed. */
  fixerThenPress:
    "The fixer works on it first. Then it waits for one press on Merge.",
  thenPress: "Waits for its checks and for one press on Merge",
  thenMerge: (names: string[]) =>
    names.length
      ? `Merges once these have passed: ${named(names)}`
      : "Merges once its checks have passed",
  /** Its checks are queued. */
  machine: (merges: boolean) =>
    `${MACHINE.title}.${merges ? " Then it merges." : ""}`,
  /** Something outside the code, in the fixer's own words. */
  outside: (note: string, merges: boolean) =>
    `${merges ? "Merges once its checks have passed. " : ""}${OUTSIDE.line(note)}`,
  noChecksYet: (minutes: number) =>
    `No checks so far. Merges ${within(minutes)} unless one starts.`,
  passedSoFar: (minutes: number) =>
    `Checks passed. Merges ${within(minutes)} unless another one starts.`,
}

const utcDay = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
})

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
    passed: "Checks passed",
    stopped: "Stopped",
    failed: "Failed",
    cancelled: "Cancelled",
    closed: "Closed",
  },
  green: "Checks passed. A person merges.",
  pressAgain:
    "Checks passed. Its change to protected files is not the one you saw: look at them, then press Merge.",
  /** Marks why a merge waits for one more press (`protectedWhy`). */
  beyondConflicts: "the fixer also changed what was not in conflict",
  pressForBeyond: (files: string) =>
    `Checks passed. The fixer also changed files that were not in conflict or are protected. Look at them, then press Merge: ${files}`,
  /** The newest base branch was brought in. */
  otherNow: (base: string) =>
    `not as before since the newest ${base} is in it.`,
  notCompared: (base: string) =>
    `Kaido brought in the newest ${base}, and cannot compare what it changes now with what you saw. Look at it, then press Merge.`,
  goneSession: "The session could not go on. A new one starts.",
  toFixer: "Back to the fixer, then it merges",
  /** What a press of Fix asks for where nothing is red. */
  sentBack:
    "Do what the team asks in what was said about it. Where that asks for nothing, look for what is wrong in it.",
  conflictsWith: (base: string) => `Conflicts with ${base}`,
  sameTwice: (why: string) =>
    `It failed twice in a row for the same reason: ${why}`,
  tooOften: (why: string) =>
    `The fixer tried several times, and it still fails: ${why}`,
  refusedOften: (why: string) => `It was refused several times: ${why}`,
  needsYou: "Needs you",
  /** After 3 days of waiting for checks. */
  outsideMerge: "Put that right and press “Try again”.",
  outsideAlone: "Put that right, then run the checks again.",
  heldBy: (run: number) => `Fix run #${run} works on it first`,
  heldDone: (run: number) => `Fix run #${run} is done with it`,
  heldForPerson: (run: number, why: string) =>
    `Fix run #${run} left it to a person. ${why}`,
  heldEnded: (run: number) =>
    `Fix run #${run} ended before its change was checked.`,
  notMerged: (why: string) => `Not merged. ${why}`,
  mergedInto: (branch: string) => `Merged into ${branch}.`,
  atRequest: (name: string) => `At the request of ${name}`,
  blocked: "GitHub blocks this merge: a required review or check is missing.",
  /** The App lacks the permission for workflow files. */
  notPermitted: "Kaido needs one more permission on GitHub to merge this.",
  notPermittedPush:
    "Kaido needs one more permission on GitHub to add the fixer's commits.",
  notPermittedUpdate:
    "Kaido needs one more permission on GitHub to test this with the newest code.",
  permitted: "The permission is there",
  onGithub:
    "Checks passed. This repository's workflow changes are merged on GitHub.",
  refusal: "The forge refused the merge",
  session: "The fixer's session",
  noChecksMerge:
    "No checks ran, so Kaido did not merge. Press Merge to decide.",
  asked: "Merge asked",
  /** The update has to get older first. */
  rests: "Waits until the update is old enough for Renovate",
  restsUntil: (until: Date) => `Until ${utcDay.format(until)} UTC`,
  notRested: "To be merged before the update is old enough",
  cancelledMerge: "Merge cancelled",
  cancelledBy: (name: string) => `Merge cancelled by ${name}.`,
  by: (name: string, mcp: boolean) => `by ${name}${mcp ? ", through MCP" : ""}`,
  noChecks: "Commits added. No checks ran.",
  stillRed: "Checks still fail.",
  stillConflicts: "It still has conflicts.",
  noResult: "The checks did not finish in time.",
  /** A merge that ended on conflicts, before those went to the fixer. */
  clashAgain: "Taken up again: the fixer solves its conflicts first",
  /** Its checks were cancelled. In the timeline, and the commit's message. */
  restarted: "Its checks were cancelled: started again",
  restartMessage: "Run the checks again",
  /** `merges`: it was asked for, and stays so. */
  keepsCancelled: (merges: boolean) =>
    `Its checks were cancelled before they were done, and Kaido could not get them to run to the end. Run them again on GitHub, and look at what cancels them.${merges ? " It still merges once they pass." : ""}`,
  /** Those of a bot's release. In the timeline, and the commit's message. */
  startedHeld: "Its checks had not started: started by Kaido",
  startMessage: "Run the checks",
  notStarted:
    "No checks ran, and Kaido could not start them. Start them on GitHub, or press Merge to decide.",
  /** They have by now, but are from before what is on the base branch. */
  olderCode: (base: string) =>
    `Its checks passed on older code than ${base} has now, and Kaido may not bring that in. Look at it, then press Merge.`,
  /** `merges`: it was asked for, and stays so. */
  noMachine: (merges: boolean) =>
    `No machine picked its tests up in 3 days. Look at what runs them.${merges ? " It still merges once they pass." : ""}`,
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
  rebasedByBot: "Rebased by its bot, still to be merged",
  /** One line: what Kaido goes on with. */
  rebasedTo: (bot: string, sha: string, dropped: boolean) =>
    `${bot} moved it to ${sha}.${dropped ? " The fixer's commits are gone, so it starts again where checks fail." : ""}`,
  otherProtected: (files: string) =>
    `Its bot pushed another change to ${files} than the one you saw. Look at it, then press Merge.`,
  otherUpdate: "Its title changed after a rebase: it is another update now.",
  pusherUnknown: "GitHub does not say yet who pushed to it.",
  unknownAuthors:
    "The fix run is done, but who made the newest commits could not be read.",
  fork: "It comes from a fork: the fixer does not work on those.",
  mergedByOther: "It was merged.",
  fine: "Nothing is wrong with it any more.",
  shared:
    "Its branch is one that others merge into, so the fixer does not push to it.",
  missing: (names: string) => `Not green: these checks never ran: ${names}`,
  botWaits: (names: string) =>
    `Its checks passed, but Renovate still held this update back (${names}), and it does not look at the fixer's commit.`,
  unknownChecks:
    "GitHub runs no checks while there are conflicts, and nothing merged before shows which normally run. Look at the checks that ran, then press Merge.",
  tooLarge: "Nothing was added: the change is too large to check.",
  tooLargeAdded:
    "Its commits are on the branch, but the change is too large to check. Look at it before you merge.",
  protectedAdded: (files: string) =>
    `Its commits are on the branch and change protected files. Look before you merge: ${files}`,
  claimed: (run: number) => `Fix run #${run} is working on this one.`,
  fixingOff: "Fixing was turned off.",
  careOff: "Work on pull requests was turned off.",
  signedOut: "The fixer is not signed in to its provider.",
  noSession: "The session could not be started.",
  lost: "The session was lost.",
  tooLong: "The session ran too long.",
  stoppedBy: (name: string) => `Stopped by ${name}.`,
}

/** The fixer judges a pull request by the team's rule. */
export const JUDGE = {
  verdict: {
    merge: "Merges once checks pass",
    fix: "Puts it right, then merges",
    close: "Out of date: closes it",
    person: "Left for you",
    step: "Waits for a step first",
    wait: "Only has to wait",
  },
  waits: "By the rule it only has to wait. Then it is judged again.",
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
  sameChange:
    "It changes the same as when a session last looked at it, so no new one started.",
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
  hint: "The fixer takes up pull requests with failing checks or conflicts, or all of them where it may merge and close. It leaves out drafts and forks. The rule can only narrow this down.",
  when: "It runs on the triage schedule, or when you press Run the fixer under Pull requests. Conflicts are taken up sooner, once nobody has pushed for an hour, and so are updates by Renovate or Dependabot once their checks are in: those that failed, and those that passed where it may merge. It can put such an update on hold, and asks you before a version is ignored. It adds commits, and merges only if you turn that on. It closes a pull request only if nothing useful is left in it, or by the rule once that is on.",
  scheduledLimit: "Runs it may start by itself in 24 hours",
  scheduledHint:
    "1 to 1,000. At most half of them go to conflicts. What you start with Run the fixer or Merge does not count. More runs use more of what your session providers allow.",
  scheduledUsed: (used: number, limit: number) =>
    `${used} / ${limit} started in the last 24 hours.`,
  scheduledNext: (next: string) => `Next slot: ${new Date(next).toUTCString()}`,
  judge: "May merge and close by itself",
  judgeHint:
    "The fixer then judges each open pull request by the rule: merge it, put it right and merge it, close it as out of date, or leave it for you. Forks, protected files, missing reviews and failing checks always stay with you.",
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

/** What the fixer says of a dependency bot's update. */
export const UPDATE = {
  /** Who put it on hold. */
  fixer: "the fixer",
  held: "The fixer put this update on hold.",
  ignore: "The fixer says to ignore this version",
}

/** A pull request that has no use any more. */
export const CLOSE = {
  button: "Close pull request",
  closing: "Closing…",
  closed: "Pull request closed",
  recommended: "The fixer says to close it",
  /** What became of it. */
  because: (why: string) => `Closed: ${why}`,
  byItself: "by Kaido, as the fixer was sure",
  /** Why Kaido leaves the close to a person. */
  left: "Left for you to close",
  outside: "Somebody outside the team opened it.",
  kept: "You said to keep it.",
  reopened: "It was opened again after a close.",
  pressed: "Somebody works on it.",
  comment: (words: string) =>
    `Kaido closed this pull request: its fixer found nothing useful left in it, and said why.\n\n${words}\n\nThe branch stays while it has commits that were not merged. If you open it again, Kaido leaves it open.`,
  /** For a confidential issue: why stays in Kaido. */
  commentAlone:
    "Kaido closed this pull request: its fixer found nothing useful left in it.\n\nThe branch stays while it has commits that were not merged. If you open it again, Kaido leaves it open.",
  noComment: "The reason could not be posted on it",
  dropped: "Renovate dropped this update. It can be closed.",
  github: "Closing needs a GitHub repository.",
}

/** Its commits reached the main branch outside Kaido. */
export const IN_MAIN = {
  outcome: (main: string) => `Already in ${main}.`,
  detail: "Its commits got there outside Kaido",
  /** On the card of one that Kaido does not close by itself. */
  note: (main: string, base: string) =>
    `Its commits are in ${main} already. Close it if ${base} does not need them.`,
  openedAgain: "Its pull request was opened again",
  reopened: "Reopened: its pull request was opened again",
  comment:
    "Already in the main branch, nothing left to merge. Kaido closed this pull request.\n\nThe branch stays while it has commits that were not merged. If you open it again, Kaido leaves it open.",
}

/** A green one that must not be merged as it is. */
export const HOLD = {
  database: (moves: string[]) =>
    `it moves the database from ${moves.join(" and from ")}, and its data has to be moved first.`,
  /** By Kaido's opinion on it, in the model's words. */
  step: (step: string) =>
    `Don't merge this yet. A step outside the code comes first: ${step}`,
  close: (why: string) => `Kaido recommends to close this. ${why}`,
  /** The question for `database`. */
  dataMoved: (to: string[]) => `Is the data moved to ${to.join(" and ")}?`,
  /** `fixer` is in the fixer's words. */
  reason: (seen: string | null, fixer: string | null) =>
    [
      seen ? `Don't merge this yet: ${seen}` : "Don't merge this yet.",
      fixer && `The fixer says: ${fixer}`,
    ]
      .filter(Boolean)
      .join(" "),
  said: "The fixer says that a step outside the code comes first.",
  anyway: "Merge anyway",
  ask: (why: string) => `${why}\n\nMerge it anyway?`,
  /** To another assistant. */
  confirm: (why: string) =>
    `${why}\nTell the person. If they merge it anyway, call this again with the text above as acceptHold.`,
}

/** What Kaido recommends for a pull request. */
/** Kaido's own words on what a person is asked about a pull request. */
export const PULL_ASK = {
  question: {
    merge: "May this be merged?",
    fix: "Send it back to the fixer?",
    /** The fixer has not worked on it. */
    fixFirst: "Send it to the fixer?",
    close_pull_request: "May this be closed without a merge?",
    hold: "Put this on hold?",
    /** Of a bot's update: it does not offer that version again. */
    ignore: "Ignore this version of the update?",
    retry: "Try again?",
    fixer: "The fixer has a question about this one. Can you answer it?",
  },
  hold: "It stays open until then.",
  retry: "Kaido tries again, and merges it once its checks pass.",
  /** They have passed. */
  retryGreen: "Kaido tries again, and then merges it.",
  /** The step as it was named, where nobody wrote a question about it. */
  step: (step: string) => `Is this done: “${step.replace(/[\s.!?…]+$/, "")}”?`,
  /** Where that is too long: the step is in the summary. */
  thatStep: "Is that done?",
  passed: "All checks passed.",
  itself: "It merges by itself once its tests pass.",
}

const files = (names: string[]) =>
  names.length ? ` (${fileNames(names)})` : ""

/** A merge that only a person can get on, and what they do about it. */
export const BLOCK = {
  permission: {
    title: "Kaido needs one more permission on GitHub",
    why: (names: string[]) =>
      `This changes ${names.length > 1 ? "workflow files" : "a workflow file"}${files(names)}, and GitHub lets an App do that only with the “Workflows” permission.`,
    whyUpdate:
      "The branch it goes into has a new change to a workflow file. To test this one with it, Kaido has to add that to its branch, and GitHub lets an App do that only with the “Workflows” permission. The others for that branch wait for this too.",
    set: "In the App's settings, set Workflows to “Read and write” and save.",
    accept: "Accept the new permission for the account.",
    then: "Kaido then merges it by itself.",
    thenAdds:
      "Kaido then adds the fixer's commits by itself and goes on from there.",
    thenUpdates:
      "Kaido then goes on by itself with this one and those that wait for it.",
    thenGreen: "Kaido then merges it by itself, once its checks have passed.",
    thenPress: "Then you can merge it here.",
    waitsFor: "Waits for you: Kaido needs one more permission on GitHub",
    openApp: "Open App settings",
    openAccount: "Open the account's page",
    again: "Check again",
    stillMissing: "GitHub does not show the permission yet.",
  },
  switchedOff: {
    title: "This one is merged on GitHub",
    why: (names: string[]) =>
      `It changes files that run the checks${files(names)}. This repository is set so that Kaido does not merge those.`,
    change:
      "Kaido can merge them after your press, if you turn that on in the repository's fix setup.",
    link: "Open the fix setup",
    waitsFor: "Waits for you: it is merged on GitHub",
  },
  forge_rule: {
    title: "GitHub's rules do not allow this merge yet",
    why: "A required review or a branch rule is in the way. See on GitHub what is missing.",
    then: "Kaido merges it by itself once GitHub allows it.",
  },
  unknown: {
    title: "GitHub refused this merge",
    why: "Merge it on GitHub, or put right what GitHub names and try again.",
    then: null,
  },
  said: "GitHub says",
  open: "Merge on GitHub",
  see: "Open on GitHub",
}

export const OPINION = {
  title: "What Kaido thinks of it",
  recommends: "Kaido recommends",
  verdict: {
    merge: "Merge",
    fix: "Fix first, then merge",
    close: "Close",
    step: "A step first",
  },
  looking: WAITS.looking,
  paused: "The model is out of usage. Kaido looks at it once there is room.",
  failed: "Kaido could not form an opinion on it.",
  again: "Look again",
  /** Before the model's words. */
  unchecked: "Where this is used could not be checked.",
  /** Stored in front of them before. */
  uncheckedOld: "I couldn't check where this is used.",
  /** Without the model. */
  failing: (names: string[]) =>
    names.length ? `These checks fail: ${named(names)}.` : "Its checks fail.",
  red: (names: string[]): string =>
    `${OPINION.failing(names)} That has to be put right before the merge.`,
  conflicting: (base: string) => `It has conflicts with ${base}.`,
  conflicts: (base: string): string =>
    `${OPINION.conflicting(base)} They have to be solved before the merge.`,
  /** `why` can hold names of checks. */
  failedInBatch: (why: string) =>
    `${why} Find out why before the merge.`.trim(),
  ownFix: "Kaido's fixer made this change.",
  /** `why` is in the model's words. */
  fixFirst: (why: string) =>
    `Kaido recommends to put something right before the merge. ${why}`,
  ask: (why: string, what: string) => `${why}\n\n${what}`,
  mergeAnyway: "Merge it anyway?",
  recommendsInstead: (verdict: string, why: string) =>
    `Kaido recommends: ${verdict}. ${why}`,
  /** To another assistant. */
  confirmMerge: (why: string) =>
    `${why}\nTell the person. If the fixer should put it right first, call this again with fix and fixFirst. If they merge it as it is, call this again with the first line above as acceptHold.`,
  confirmClose: (why: string) =>
    `${why}\nTell the person. If they close it all the same, call this again with anyway.`,
  /** What the fixer was given, among what failed. */
  asked: "What Kaido found",
  notFixed:
    "The fixer changed nothing about what Kaido found. Look at its note, then decide.",
  working: "The fixer is working on it already. Stop that run first.",
  noModel: "No language model is configured (KAIDO_LLM_*).",
  notOpen: "Kaido does not know such an open pull request.",
  draft: "A draft gets no opinion.",
  byRule:
    "What is recommended here follows from fixed rules, not from the model.",
  already: "It is being looked at already.",
}

/** The Merge button on a pull request. It says what it does. */
export const MERGE = {
  button: "Merge",
  merging: "Merging…",
  /** Kaido does not merge this one. */
  fixOnly: "Have it fixed",
  /** To another assistant too. */
  onGithub:
    "It changes files that run the checks, and this repository is set so that Kaido does not merge those. Merge it on GitHub, or change that in the repository's fix setup (mergeWorkflows).",
  noChecks: "Merge without checks",
  retry: "Try again",
  neverRan: (names: string[]) => `Never ran: ${names.join(", ")}`,
  cancel: "Cancel merge",
  draft: "A draft cannot be merged.",
  noRepo: "That repository does not exist.",
  github: "Merging needs a GitHub repository.",
  merged: "It is merged already.",
  changed: "It changed since you looked. Look at it again, then press again.",
  older: "The fixer is working on an older commit of it. Stop that run first.",
  again: "It changed meanwhile. Press again.",
  nothingWaits: "No merge is waiting.",
  byFix: (run: number) =>
    `Fix run #${run} merges it by itself once the checks are in.`,
  fork: "From a fork, so the fixer cannot put it right.",
  fixingOff: (repo: string) =>
    `Fixing is off for ${repo}, so the fixer cannot put it right.`,
  shared:
    "Its branch is one that others merge into, so the fixer does not work on it. It can be merged once its checks pass.",
  confirmFix:
    "Checks fail or there are conflicts. Confirm that the fixer gets it green and then merges (fix).",
  /** Kaido does not merge this one. */
  confirmFixOnly:
    "Checks fail or there are conflicts. Confirm that the fixer gets it green (fix). A person merges it on GitHub after that: it changes files that run the checks.",
  confirmWorking:
    "The fixer is working on it. Confirm that it merges once green (fix).",
  confirmMissing: (names: string) =>
    `These checks never ran on it: ${names}. Confirm that you merge without them (acceptMissing).`,
  confirmNoChecks:
    "There are no checks on it. Confirm that you merge without (acceptNoChecks).",
  recent: "Recently merged or closed",
}

const CLOSED_AS: Record<CloseReason, string> = {
  fixed: "as fixed",
  wont_fix: "as won't fix",
  not_a_bug: "as not a bug",
  spam: "as spam",
  duplicate: "as a duplicate",
  recovered: "as recovered",
}

/** Many pull requests at once: the plan, and what became of each. */
export const TRIAGE = {
  permission: "A session asks to be allowed a step.",
  stacked: (number: number) =>
    `It goes into the branch of #${number}, so that one comes first.`,
  noOpinion: "Kaido has no opinion on this commit.",
  /** Why the issue it was made for leaves it to a person. */
  issue: {
    confidential: (number: number) => `Its issue ${number} is confidential.`,
    closed: (number: number, reason: CloseReason | null) =>
      `Its issue ${number} was closed ${reason ? CLOSED_AS[reason] : "without a reason"}, not as fixed.`,
  },
  acceptIssue: (why: string) =>
    `${why} Ask the person about this one by itself. If they agree, send its acceptIssue from triage_pull_requests along.`,
  /** Why the fixer did not take it up by itself. */
  auto: {
    fixingOff: (repo: string) => `Fixing is off for ${repo}.`,
    dropped: "Renovate gave it up, and the rule leaves those to a person.",
    mayNot:
      "Nothing in it needs a fix, and the rule may not merge or close by itself.",
    judged: "It was judged at this commit already, or its merge taken back.",
    tried:
      "Kaido tried as often as it does by itself, or asked something about this commit. A push by a person starts that again.",
    capped: "The rule has started all its runs for these 24 hours.",
    next: "The rule takes it up at its next look.",
    byHand: "The rule runs on the triage schedule, and none is set.",
  },
  twice: (number: number) => `#${number} is in it twice.`,
  /** `why` can be in a model's words. */
  other: (why: string) =>
    `Not among what can be decided together this way. ${why}`,
  unexpected: "Something went wrong. Look at it before you try again.",
  notTried: "Not tried: GitHub takes no more requests for now.",
  willMerge: "Merges, once Kaido has seen all of its checks pass.",
  willFix: "The fixer puts it right first. Then it merges by itself.",
  willClose:
    "Closes it without a merge. Its branch stays while it has commits that were not merged.",
}
