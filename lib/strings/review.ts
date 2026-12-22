/** The words of the review area: overview, issues, rules, notifications. */

export const REVIEWER = "AI issue reviewer"

/** The fixed verdict set, as screen 07 lists it. */
export const VERDICT_TABLE: readonly { verdict: string; meaning: string }[] = [
  {
    verdict: "fix",
    meaning:
      "Queue a fix run on a named repository. Offered only where fixing is set up",
  },
  { verdict: "ask", meaning: "Ask the reporter for more information" },
  { verdict: "close · fixed", meaning: "Already fixed" },
  { verdict: "close · wont_fix", meaning: "Valid, but we will not do it" },
  { verdict: "close · not_a_bug", meaning: "Works as designed" },
  { verdict: "close · spam", meaning: "Counts against the reporter" },
  { verdict: "duplicate", meaning: "Close it and point to another issue" },
  {
    verdict: "human review",
    meaning:
      "Suggest any verdict above and wait for you. You approve it or choose another",
  },
  { verdict: "hold", meaning: "Leave open, look again next run" },
]

export const NOTICES = {
  merged: (number: number) => `We added your report to issue #${number}.`,
  closed: {
    fixed: "This is fixed.",
    wont_fix: "We looked at this and will not be changing it.",
    not_a_bug: "We looked at this: it works as designed.",
    spam: "This was closed.",
    duplicate: "This was closed as a duplicate.",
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
  reason: (app: string) => `You get this because you reported this to ${app}.`,
  answer: "Answer",
  status: "See the status",
}
