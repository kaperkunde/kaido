/** The one card of an issue or a pull request: its buttons and Kaido's words. */

import type { Owner } from "@/lib/core/state/types"

/** The badge where there is no severity. */
export const BADGE = {
  bug: "Bug",
  feature: "Feature",
  question: "Question",
  other: "Other",
  update: "Update",
}

export const BUTTON = {
  merge: "Merge",
  mergeAnyway: "Merge anyway",
  mergeAfterStep: "Yes, merge",
  notYet: "Not yet",
  triage: "Triage",
  fix: "Fix",
  fixPr: "Fix and leave for review",
  fixMerge: (branch: string) =>
    `Fix and merge into ${branch} after checks pass`,
  close: "Close",
  ignore: "Ignore version",
  hold: "Hold",
  resume: "Resume",
  reopen: "Reopen",
  chat: "Chat",
  closeChat: "Close chat",
  comment: "Comment",
  postIt: "Post it",
  keepIt: "Keep it in Kaido",
  reply: "Send",
  commentAndSend: (to: Owner) =>
    to === "fixer" ? "Comment and send to fixer" : "Comment and send to triage",
  cancel: "Cancel",
  send: "Send",
  move: (app: string) => `Move to ${app}`,
  askReporter: "Ask the reporter",
  sameAs: (number: number) => `Same as #${number}`,
  reopenOther: (number: number) => `Reopen #${number}`,
  waitFor: (number: number) => `Wait for #${number}`,
  waitForPull: (repo: string, number: number) =>
    `Wait for ${repo} PR ${number}`,
  closeAs: {
    fixed: "Close as fixed",
    wont_fix: "Close as won’t change",
    not_a_bug: "Close, no bug",
    spam: "Close as spam",
  },
  /** The no to a question whether to fix the rest too. */
  closeRest: "No, close it",
  /** To a step that only a person can do: it closes, or stays open on hold. */
  stepDone: "Done",
  leaveStep: "Leave it",
  allowOnce: "Allow once",
  allowAlways: "Always allow",
  dontAllow: "Don’t allow",
  openPcp: "Answer in PCP",
  openSession: "Open its session",
  openSettings: "Open its settings",
  openFixSetup: "Open fix setup",
  without: "Go on without it",
  stop: "Stop the fix",
  giveRead: "Let it read",
  onGithub: "Merge on GitHub",
  openPull: "Open pull request",
  openRun: "Open the run",
  openRepositories: "Open repositories",
  appSettings: "Open App settings",
  checkAgain: "Check again",
  tryNow: "Try now",
}

/** Somebody's words, which cannot end the quotation themselves. */
const quoted = (words: string) => `“${words.replace(/[“”„‟"]/g, "'")}”`

/** The question that a button of Kaido's answers. */
export const QUESTION = {
  fix: "Fix this?",
  tryAgain: "Try again?",
  hold: "Put this on hold?",
  close_fixed: "Close this as fixed?",
  close_wont_fix: "Close this without a change?",
  close_not_a_bug: "Close this, as it works as it should?",
  close_spam: "Close this as spam?",
  ask_reporter: "Ask the reporter this?",
  duplicate: (number: number) => `Is this the same as #${number}?`,
  reopen: (number: number) =>
    `Is this the same as #${number}, and should that one open again?`,
  waitFor: (number: number) => `Wait until #${number} is done?`,
  waitForPull: (repo: string, number: number) =>
    `Wait until ${repo} PR ${number} is merged?`,
  move: (app: string) => `Move this issue to ${app} and fix it there?`,
  app: "Which app is this about?",
  /** `does`: the fixer's words, so they are quoted. */
  tool: (tool: string, does: string | null) =>
    `May the fixer use ${tool}${does ? ` to ${quoted(does)}` : ""}?`,
  permission: "Go on without this step?",
  session: "Answer it in its session?",
  signIn: "Sign the fixer in again?",
  merge: (branch: string) => `Merge into ${branch}?`,
  sendBack: "Send it back to the fixer?",
  /** The fixer has not worked on it. */
  sendFirst: "Send it to the fixer?",
  close_pull_request: "Close this without merging?",
  onGithub: "Merge this one on GitHub?",
  onForge: "Merge this one where it is?",
  linkApp: "Link an app to this repository?",
  workflows: "Give Kaido this permission on GitHub?",
  unclear: "Go on with what the fixer thinks best?",
}

/** Stored on cards from before: the button says it better. */
export const OLD_QUESTIONS = [
  "May the fixer work on this?",
  "What should happen with this?",
  "Is this fixed, so that it can be closed?",
  "May this be closed without a change?",
  "Does this work as it should, so that it can be closed?",
  "Is this spam?",
  "May this question go to the reporter?",
  "Is this the same as the other issue?",
  "What should the fixer do?",
  "May this be merged?",
  "May this be closed without a merge?",
]

export const SUMMARY = {
  toReporter: (question: string) => `The question: “${question}”`,
  reads: (repos: string[]) => `The fixer also reads ${repos.join(", ")}.`,
  asksToRead: (repos: string[]) => `It asks to read ${repos.join(", ")}.`,
  fixerSays: (why: string) => `Why, in the fixer’s words: ${quoted(why)}`,
  /** What the tool can do there. */
  call: {
    read: "It only reads there, and can change nothing.",
    write: "It can change something there.",
    destructive: "It can delete or overwrite something there.",
    unknown: "It is not known whether it changes something there.",
  },
  permission: (wants: string | null) =>
    wants
      ? `A step needs a person’s permission: ${wants}`
      : "A step needs a person’s permission. The session shows which.",
  fixingOff: (app: string) => `Fixing is off for every repository of ${app}.`,
  github: (said: string) => `GitHub says: ${said}`,
  session: "The session waits for an answer that only it can take.",
  signedOut: "No fix starts until the fixer is signed in again.",
  blocked: "What it waits for cannot be answered here.",
  noPull: "Its pull request is ready, and Kaido cannot merge it from here.",
}

/** On the card of an issue that goes on by itself: what happens then. */
export const THEN = {
  /** `into`: where it merges by itself. Null: a person does. */
  checks: (into: string | null) =>
    `The fix is built. Once its checks pass, ${into ? `it merges into ${into}` : "it is yours to merge"}.`,
  mergeTurn: "Its checks are in. It goes on by itself when its turn comes.",
  place: (began: boolean) =>
    `The fixer ${began ? "goes on with" : "starts on"} it once another one makes room.`,
  usage: (began: boolean) =>
    `The fixer ${began ? "goes on with" : "starts on"} it once there is usage again.`,
  /** `why`: what stopped it, as it was stored. */
  stopped: (why: string) => `${why} Kaido keeps trying.`,
  outside: (note: string) =>
    `It waits for: ${note} Kaido watches its checks and goes on by itself.`,
  fixer: (began: boolean) =>
    `Then the fixer ${began ? "goes on with" : "starts on"} it by itself.`,
  triage: "Then triage looks at it again.",
  answer: (to: Owner) =>
    `The answer goes to ${to === "fixer" ? "the fixer" : "triage"}.`,
}

/** On the page of an issue: what stands behind its question. */
export const BACKGROUND = "Why this is asked"

/** The fixer, while no new fix starts. */
export const FIXER_CARD = {
  name: "Fixer",
  title: "New fixes are paused",
  byPerson: "New fixes wait in line. Sessions at work go on.",
  reached: "The usage limit is reached. Fixes go on by themselves.",
  near: (percent: number) =>
    `${percent}% of the usage limit is used, so new fixes wait. Sessions at work go on.`,
  trying: "Kaido is trying whether they can go on.",
  goesOn: "They go on at",
  triesAgain: "Kaido tries again at",
}

/** A press that is asked about once more, as it protects something. */
export const CONFIRM = {
  ahead: (from: string[], to: string) =>
    `From now on, a change that a fix in ${from.join(" or ")} needs in ${to} starts without asking you, where the work began with somebody trusted. This lists ${to} under “Changes in other repositories” in the fix setup of ${from.join(" and ")}, where you can take it back.`,
  title: "Are you sure?",
  mergeInto: (branch: string) =>
    `The fix merges into ${branch} once its checks pass. Nobody looks at it before that.`,
  noChecks: "No checks ran on this pull request.",
  neverRan: (names: string[]) => `These checks never ran: ${names.join(", ")}.`,
  tooYoung:
    "The update is not old enough for Renovate yet. That wait is there because a bad release is often found in its first days.",
  closePull:
    "It is closed without a merge. The branch stays while it has commits that were not merged.",
  always:
    "Then this tool runs with any arguments and without asking, for every fix of this app.",
  wholeCall: (tool: string) => `The tool is ${tool}. This is the whole call:`,
}

export const CLOSE_DIALOG = {
  title: "Why is it closed?",
  wont_fix: "Won’t change",
  not_a_bug: "Not a bug",
  fixed: "Fixed already",
  spam: "Spam",
  duplicate: "Duplicate",
  number: "Number of the other issue",
}
export const REPO_DIALOG = { title: "Fix it in which repository?" }

export const COMMENT_BOX = {
  label: "Comment",
  everyone: "Everyone who can open this issue can read it.",
  everyonePull: "Everyone who can open this pull request in Kaido can read it.",
  posted: (forge: string, open: boolean) =>
    `It is also posted on ${forge}.${open ? " Anyone can read it there." : ""}`,
  onlyHere: "It stays in Kaido.",
  who: "Who sees it",
  readers: { team: "Team only", watchers: "Watchers" },
  note: "Only your team sees it. Triage reads it, the fixer does not.",
  toWatchers: "Everyone watching gets this. It cannot be taken back.",
  sentTo: (count: number) =>
    count === 1 ? "Sent to 1 watcher." : `Sent to ${count} watchers.`,
  saved: "Comment saved.",
  waits: (forge: string) => `${forge} did not take it yet. Kaido tries again.`,
  failed: (forge: string) => `${forge} refused it. You can post it again.`,
  sent: (to: Owner) =>
    to === "fixer" ? "Sent to the fixer." : "Sent to triage.",
}

/** Before the time at which a pull request goes on by itself. */
export const CARD_UNTIL = {
  update: "It has to wait until",
  fixer: "If they are still there, the fixer solves them from",
}
