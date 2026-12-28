/** The words of trusted requesters: the list, the runs and the request form. */

export const PROTECTED_WORKFLOWS = ".github/**"

export const trustErrors = {
  badLogin: "That is not a GitHub login.",
  badEmail: "That is not an email address.",
  oneOf: "Give a GitHub login or an email address, not both.",
  noGithub: "Connect GitHub to this organization first.",
  noAccount: "GitHub has no account with that login.",
  notAPerson: "Only a person's account can be trusted.",
  changed:
    "That login now belongs to another account. Look at it again before you add it.",
  listed: "That is already on the list.",
  noEntry: "That entry does not exist.",
  removed: "That entry was removed. Propose it again.",
  noApp: "That app does not exist.",
  browserOnly: "An admin confirms this in the browser.",
  accountGone: "GitHub no longer has this account. Discard the proposal.",
  renamed: (login: string) =>
    `This account is now @${login}. Check it, then add it again.`,
  reservedId: 'A reporter id cannot start with "admin:".',
}

/** Why a trusted request went to a person after all. */
export const trustNotes = {
  noRepo:
    "This is a trusted request, but Kaido cannot tell which repository to fix it in.",
  again:
    "This is a trusted request that already had a fix run. A person decides whether to try again.",
  lapsed:
    "This request is no longer trusted: the person was removed from the list, the app's key may no longer vouch, or somebody else changed the text.",
  replied:
    "The person who asked has replied or closed it since (or somebody else closed it). Read the issue first.",
}

export const trustActivity = {
  /** For an entry without a label. Never the address: the model reads this. */
  byEmail: "a trusted email address",
  verdict: (name: string, said: string) =>
    `trusted request from ${name} (the reviewer said ${said})`,
  /** What it said where its answer could not be read. */
  noAnswer: "nothing that Kaido could use",
  runDetail: (name: string, said: string) =>
    `Trusted request from ${name}. The reviewer said ${said}.`,
  lapsed: "No longer a trusted request",
  replied: "The requester replied or closed it: a person decides",
  appAccount: (key: string) => `an account the app trusts (key ${key})`,
  filed: (name: string, throughMcp: boolean) =>
    throughMcp ? `Filed by ${name} through an agent` : `Filed by ${name}`,
}

export const trustCopy = {
  tab: "Trusted requesters",
  title: "Trusted requesters",
  lead: "What these people ask for is always fixed: a GitHub account in its own issues, an email address through an app's portal. It still has to pass the checks.",
  rules: [
    "Only a new issue they open themselves counts. Imported issues and comments do not.",
    "For an email address, only a portal report counts, once they open the link Kaido mails them and confirm it. An address an app sends through the API does not.",
    "If they comment on their issue or reply afterwards, a person decides.",
    "To stop a fix, comment on the issue, reply or close it.",
    "It merges only where fixes are merged and a branch is named. Otherwise you get a pull request.",
    "Changes to protected files, and to .github, wait for a person. Only routine workflow changes do not, in a repository where you turned that on.",
    "The issues you file with New request are trusted too.",
    "So is what an app sends for an account it trusts, with an API key you allowed to say so (the app's API keys).",
  ],
  list: "On the list",
  empty: "Nobody is on the list yet.",
  waiting: "Waiting to be confirmed",
  waitingHint: "Check that this is the right person. Then add them.",
  fromNow: "Only what they send from now on counts.",
  confirm: "Add to the list",
  discard: "Discard",
  remove: "Remove",
  lookUp: "Look up",
  lookingUp: "Looking up…",
  propose: "Add someone",
  who: "GitHub login or email address",
  label: "Label (optional)",
  labelHint: "A word your rules can use, such as owner.",
  app: "Applies to",
  allApps: "All apps",
  columns: {
    person: "Person",
    id: "Account id",
    app: "Applies to",
    added: "Added",
    created: "Account made",
    proposed: "Proposed by",
    removed: "Removed",
  },
  seen: "Seen on your issues",
  seenHint: "These accounts have reported something. None is on the list.",
  add: "Look up",
  history: "Removed",
  by: (name: string) => `by ${name}`,
  throughAgent: (name: string) => `${name}, through an agent`,
  removedApp: "a removed app",
  chip: "Trusted request",
  reportChip: "Trusted",
  via: (app: string) => `posted by the app ${app}`,
  viaAgent: "filed through an agent",
  admin: "Admin",
}

export const requestCopy = {
  button: "New request",
  title: "New request",
  lead: "What you ask for here is always fixed, if fixing is on for the app. It waits for the next review.",
  app: "App",
  text: "What do you want?",
  textHint: "The first line is the title.",
  send: "File request",
  sending: "Filing…",
  noApps: "Add an app first.",
}

/** An issue that stays with the team, whichever form files it. */
export const confidentialCopy = {
  label: "Confidential, for example a security finding",
  hint: "It stays in Kaido: no issue in the repository, no public page. A fix still goes to the repository, without saying why. You can change this on the issue, under More.",
  chip: "Confidential",
  make: "Make confidential",
  takeOff: "No longer confidential",
  takeOffConfirm:
    "Take confidential off? Its text can then get out: Kaido may copy the issue to the repository, its public page opens, other reports can join it, and pull requests say what it is about.",
  /** On the timeline. */
  made: "Made confidential",
  off: "No longer confidential",
  /** Why the reviewer's duplicate waits for a person. */
  intoOpen:
    "This issue is confidential and the other one is not, so a person decides whether they are the same.",
  leftTitle: "Already outside Kaido",
  leftHint:
    "This was out before the issue was made confidential. Kaido deleted nothing: look at it yourself.",
  told: (runs: number[]) => `Told the session of fix run ${numbers(runs)}.`,
  notYetTold: (runs: number[]) =>
    `The session of fix run ${numbers(runs)} hears it as soon as it can take a message.`,
}

const numbers = (values: number[]) =>
  values.map((value) => `#${value}`).join(", ")

/** What was outside when an issue was made confidential, one line each. */
export const confidentialLeft = {
  forgeIssue: (repo: string, number: number) =>
    `Issue ${number} in ${repo}, with its comments. Kaido writes nothing more there.`,
  pull: (repo: string, number: number) =>
    `Pull request ${number} in ${repo}. Its title, text and commits may say what this is about.`,
  branch: (repo: string, name: string) =>
    `Branch ${name} in ${repo}. Its name and commits may say what this is about.`,
  atWork: (run: number) =>
    `Fix run #${run} was at work. What its session pushed until it was told may say what this is about.`,
  page: "Its public page was open to those with the link. It is closed now.",
  emails: (count: number) =>
    count === 1
      ? "1 email about it was sent. Those who follow it still get its news by email."
      : `${count} emails about it were sent. Those who follow it still get its news by email.`,
  webhooks: (count: number) =>
    `${count} ${count === 1 ? "message" : "messages"} about it went to the app’s webhook.`,
  related: (issues: number[]) =>
    `${numbers(issues)}: closed as the same, or filed by its fixer, and not confidential.`,
}

/** Filing what somebody told the team outside Kaido. */
export const receivedCopy = {
  link: "File a report you received",
  title: "File a report you received",
  lead: "For what somebody sent you outside Kaido, for example by email. It is handled like any other report, not as your own request.",
  email: "Their email address",
  emailHint:
    "They get the issue’s updates there, without confirming. Check the address.",
  text: "What did they write?",
  textHint: "It can join an issue that is about the same.",
  send: "File report",
  activity: (name: string, throughMcp: boolean) =>
    `Filed by ${name}${throughMcp ? " through an agent" : ""} for somebody who wrote to the team`,
}

/** Reporting a problem with Kaido itself. */
export const kaidoCopy = {
  appName: "Kaido",
  link: "Report a problem with Kaido",
  button: "Report a problem",
  title: "Report a problem with Kaido",
  lead: (app: string, organization: string) =>
    `Filed in this install, under the app ${app} in ${organization}. It is not sent to Kaido's makers.`,
  text: "What is wrong, or what do you want?",
  send: "File report",
  fork: "To have problems fixed, fork Kaido, give your GitHub App access to the fork and connect it to the app Kaido. A fix reaches this install when you deploy it from your fork.",
  connect: "Connect your fork",
}
