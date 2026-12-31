/** Every word reporters see. */
export const publicStrings = {
  homeWelcome: "Tell us what is broken or missing.",
  homeEmpty: "Nothing to report here yet",

  signIn: "Sign in",
  signOut: "Sign out",
  adminHome: "Go to admin",
  myIssues: "My issues",
  myIssuesEmpty: "No issues yet",
  myIssuesEmptyWhy: "Reports you send with this address show here.",
  unconfirmedTitle: "Not confirmed yet",
  unconfirmedWhy:
    "Somebody sent these with your address. If it was you, confirm them: they are more likely to be fixed, and you get updates.",
  unconfirmedHeld: "The team gets this when you confirm it",
  unconfirmedMail: "Email me a link to confirm",
  unconfirmedMailed: "Check your email to confirm.",
  fileNew: "Report something",
  otherAccount: "Use another account",
  signInAs: "Continue as",
  signInLasts: "This signs you in on this browser for a year.",
  signInReplaces: "You are signed in here as",
  signInReplacesWhy: "Continuing signs you out of that account.",
  signInSwitch: "Switch account",
  signInStay: "Stay signed in as I am",
  signInAgain: "Get a new link",
  sendingAs: "You are signed in as",
  sendingAsWhy: "We send updates and questions there.",

  portalTitle: "Tell us what went wrong",
  portalIntro: "Report a bug or ask for something. We read every report.",
  textLabel: "What happened?",
  textHint: "Include what you did and what you expected.",
  emailLabel: "Your email",
  emailPlaceholder: "you@example.org",
  confirmNudgeTitle: "Confirm your email",
  confirmNudge:
    "We email you a link. Confirmed reports are more likely to be fixed, and you get updates and questions from us.",
  noEmailTitle: "No email",
  noEmailNudge:
    "Your report counts, but it is less likely to be acted on. We can’t ask follow-up questions or tell you what happened.",
  anonymousTitle: "Anonymous",
  anonymousNudge: "No contact details needed. You will not get updates.",
  send: "Send report",
  sending: "Sending…",
  noAccount: "No account needed.",
  honeypot: "Leave this empty",
  termsBefore: "By sending you accept the",
  terms: "terms",
  privacy: "privacy notice",

  replyTitle: (number: number) => `Reply about issue #${number}`,
  replyIntro: "Your answer goes to the team.",
  replyLabel: "Your reply",
  replySend: "Send reply",
  replyExpired: "That reply link no longer works.",

  checkTitle: "Check your email",
  checkSentTo: "We sent a link to",
  checkThen: "Click it to confirm your address and finish sending your report.",
  checkSaved: (number: number | null) =>
    number
      ? `Report #${number} is saved. Until you confirm, it counts as unverified.`
      : "Your report is saved. It is sent when you confirm.",
  seeStatus: "See its status",
  checkSpam: "No email within 5 minutes? Check spam.",
  checkNothing: "Open the link we emailed you to confirm your address.",
  resend: "Resend link",
  resent: "Sent again.",
  useAnother: "Use another address",
  useAnotherSend: "Send to this address",
  fileAgain: "Or file again without an email",
  mailFailed: "We could not send the email. Try “Resend link”.",

  confirmTitle: "Confirm your email",
  confirmReport: "Confirm your address to finish sending your report.",
  confirmAddress: "Address:",
  confirmSignsIn:
    "Confirming signs you in with this address on this browser for a year.",
  confirmStays: "You are signed in here as",
  confirmStaysWhy:
    "You stay signed in with that address, unless you tick this:",
  confirmSwitch: "Sign me in with the new address instead",
  confirmCheck: "Confirm only if you wrote this:",
  confirmFollow: (number: number) =>
    `Confirm your address to follow issue #${number}.`,
  confirmButton: "Confirm",
  confirmInvalid: "This link has expired or is not valid.",
  backToForm: "Go to the report form",
  confirmLater: "Sign in to get a new link for your report",

  issueNumber: (number: number) => `Issue #${number}`,
  received: "Report received",
  status: {
    new: "We received this",
    open: "We are looking at this",
    waiting_review: "We are looking at this",
    waiting_reporter: "We need more information",
    fix_running: "We are fixing this",
  },
  closed: {
    fixed: "This is fixed",
    wont_fix: "We will not change this",
    not_a_bug: "This is not a bug",
    spam: "Closed",
    duplicate: "This is tracked elsewhere",
    recovered: "This works again",
    other: "Closed",
  },
  duplicateOf: (number: number) => `See issue #${number}`,
  reportedBy: (count: number) =>
    count === 1 ? "1 person reported this" : `${count} people reported this`,
  progress: "Progress",
  steps: ["Received", "Understood", "Fix in progress", "Released"],
  summaryOnly:
    "This page opens only with its private link, so keep the link. It shows a summary; report text stays private.",
  updatesTitle: "Get updates",
  updatesIntro: "Add your email and we tell you when this changes.",
  follow: "Follow this issue",
  followSent: "Check your email to confirm.",
  plusTitle: "I have this problem too",
  plusButton: "+1 this issue",
  plusDone: "Counted. Thank you.",
  sent: "Thank you, your report is in.",
  confirmed:
    "Your address is confirmed. We will keep you posted. Signed in with it, you find this under “My issues”.",

  aboutTitle: "About Kaido",
  aboutTagline: "Where your report goes, and what happens with it.",
  aboutIntro:
    "Kaido is open-source, self-hosted support for small teams. It runs this page.",
  aboutSteps: [
    [
      "Collect",
      "Reports come from an app, a code repository or a page like this one.",
    ],
    [
      "Merge",
      "Reports about the same problem become one issue. Everybody who sent one is counted.",
    ],
    [
      "Triage",
      "AI sorts each issue by the team’s rules: fix it, ask for more, or close it. It can leave the choice to the team.",
    ],
    [
      "Fix",
      "A coding agent works on what triage or the team chose to fix. Those who gave an address hear back.",
    ],
  ] as const,
  source: "Source code",
  docs: "Documentation",

  legalMissing: "This document is not available.",
  legal: {
    terms: ["Terms", "Terms of Use", "The terms for sending a report."],
    privacy: ["Privacy", "Privacy Notice", "What is stored, and why."],
    subprocessors: ["Subprocessors", "Subprocessors", "Who processes data."],
  },

  errors: {
    textShort: "Say a little more about what happened.",
    textLong: "That is too long. Keep it under 10,000 characters.",
    emailBad: "That does not look like an email address.",
    emailNeeded: "Add your email so we can confirm the report.",
    anonymousOff: "This app needs an email address.",
    tooMany: "Too many tries. Wait a few minutes and try again.",
    tooManyMails:
      "Too many mails went to that address. If it is an admin's, a link is still on its way. Otherwise try again in an hour.",
    gone: "That is no longer available.",
    closed: "This issue is closed.",
    otherSession:
      "You are signed in with another address. Reload this page to switch.",
  },

  mail: {
    confirmSubject: (app: string) => `Confirm your report about ${app}`,
    confirmHeading: "Confirm your email",
    confirmBody: "Open this link to confirm your address and send your report.",
    confirmCta: "Confirm my report",
    followSubject: (app: string, number: number) =>
      `Follow issue #${number} of ${app}`,
    followHeading: "Follow this issue",
    followBody: "Confirm your address and we tell you when this changes.",
    followCta: "Confirm and follow",
    signInSubject: "Your sign-in link",
    signInHeading: "Sign in",
    signInBody:
      "Open this link to see your issues. It works once, for an hour.",
    signInCta: "Sign in",
    signInReason: "You asked for a sign-in link.",
    ignore: "If this was not you, ignore this mail. Nothing happens.",
    reason: "Someone entered this address on our support page or in an app.",
  },
}
