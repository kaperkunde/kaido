/**
 * Why Kaido asks a person instead of going on by itself: one short line beside
 * the question of a card. Not what the change does or how its checks went.
 */

import type { FindingHold } from "@/lib/generated/prisma/client"

/** Of an issue. */
export const WHY_ISSUE = {
  app: "Kaido could not tell which app this is about.",
  permission: "The session’s provider lets only a person allow this step.",
  access: "The session has no access to this, and only a person gives it.",
  tool: "This tool is not allowed for every fix of this app.",
  session: "The session asks this itself, and takes the answer only there.",
  signedOut: "Only a person can sign the fixer in.",
  stuck: "Kaido cannot get this on from here.",

  // The fixer
  fixer: "The fixer stopped at something that only you can decide or do.",
  fixerCloses: "The fixer would close this, and leaves that to you.",
  approved: "You chose this fix, so the fixer does not close it by itself.",
  trusted:
    "This is a trusted request, so the fixer does not close it by itself.",
  comment: "Somebody commented, and the fixer had not read that when it ended.",
  news: "A report came in that the fixer had not read when it ended.",
  notReproduced: "The bug could not be reproduced with a test.",
  onlyReproduced: "This repository has only reproduced bugs fixed without you.",
  ended: "Kaido does not start a fix again by itself once it has ended.",
  reopened: "The issue was closed and is open again.",
  rest: "Your yes to the first fix does not count for what is left.",
  byHand: "No fixer can do this step.",

  // Who it comes from
  untrusted: "Somebody who is not trusted has a word in this.",
  keyless: "Nobody has confirmed who sent one of these reports.",
  finding: "The fixer filed this itself.",
  origin: "The fixer filed this, and not from trusted reports alone.",
  change: "The fix of another repository asked for this change.",
  ahead: "The repository that needs this change does not allow it ahead.",
  privateFinding: "What the fixer filed may hold something private.",
  aside: "The fixer found this while it worked in another repository.",
  lapsed: "The request is not trusted any more.",
  replied: "The person who asked has replied or closed it since.",
  again: "This trusted request had a fix run already.",

  // What would happen
  always: "This app has you asked before every fix.",
  move: "Only a person moves an issue to another app.",
  handover: "The fixer would move this to another repository.",
  reads: "The fix would read a repository that needs your approval.",
  noRepo: "Kaido cannot tell which repository to fix this in.",
  notThere: "The change belongs in a repository that Kaido does not fix now.",
  namesRepo: "The question may name a private repository.",
  namesTool: "The question names a tool of yours.",
  confidential: "This issue is confidential, and the other one is not.",
  /** `how`: "closed by a person". */
  older: (how: string) => `The older issue was ${how}.`,
  hold: "Only a person puts an issue on hold.",
  main: "Kaido fixes a failing main branch by itself only once, and not after a person decided on it.",
  mainNoBug: "The fixer found no bug, but this still fails on the main branch.",
  mainOff: "Fixing is off for this repository.",

  noAnswer: "Triage came to no usable answer.",
  triage: "Triage did not want to decide this without you.",
  unknown: "Kaido has no note of why it left this to you.",
}

/** Why Kaido did not file a change that a fix needs elsewhere. */
export const WHY_HELD: Record<FindingHold, string> = {
  private:
    "The text may hold something private, and others may be able to read it there.",
  chain:
    "The fixer filed this issue itself, and files nothing more from it without you.",
  no_app: "Kaido could not tell which app gets this change.",
  several_apps: "Kaido could not tell which app gets this change.",
  refused: "The app that gets this change did not take it.",
  no_repo: "Kaido could not file this change there when the fixer asked.",
}

/** Of a pull request. */
export const WHY_PULL = {
  forge: "Kaido merges only on GitHub.",

  // Settings
  repo: "Every merge in this repository is left to a person.",
  repoOrRules:
    "Merges in this repository are left to a person, unless your triage rules say otherwise.",
  rules: "Your triage rules left this merge to you.",
  fixingOff: "Fixing is off for this repository.",
  careOff: "The fixer does not work on open pull requests.",
  mayNotMerge: "Kaido may not merge or close pull requests by itself.",
  dayOver: "The fixer has started all the runs that it may in a day.",
  onGithub:
    "Workflow changes in this repository are merged on GitHub, not by Kaido.",
  workflows: "Workflow changes in this repository are left to a person.",
  protected: "It changes files that are protected in this repository.",

  // What stopped it
  permission: "The GitHub App lacks a permission that only its owner can give.",
  rule: "GitHub’s rules do not allow this merge yet.",
  refused: "GitHub refused this merge.",
  sameTwice: "The same thing failed twice.",
  tooOften: "The fixer tried several times, and it still fails.",
  refusedOften: "The merge was refused several times.",
  late: "Its checks did not finish in time.",
  stuck: "The fixer could not get this on without you.",
  tried: "The fixer has tried this already, and does not try again by itself.",
  step: "A step outside the code comes first, and Kaido cannot see if it is done.",
  beyond: "The fixer changed more than the files with conflicts.",

  // Who decides
  fork: "It comes from a fork, and the fixer does not work on those.",
  shared: "Others merge into its branch, so the fixer does not push to it.",
  schedule: "The fixer takes this up by itself only on the triage schedule.",
  fixer: "The fixer left this to you.",
  opinionFix: "Kaido starts no fix on its opinion alone.",
  opinionClose: "Kaido closes nothing on its opinion alone.",
  notSure: "Kaido closes one by itself only where the fixer is sure.",
  dropped: "Renovate gave this update up, and Kaido leaves the close to you.",
  asPull: "This fix was started as a pull request that you merge.",
  runOver: "Its fix run is over, so nothing merges it by itself.",
  notJudged: "The fixer has not judged this version yet.",
}

export const WHY_SETTING = (name: string) => `Setting: ${name}`
