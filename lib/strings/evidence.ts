/** What goes into a fix's task beside the text of the reports. */
export const EVIDENCE = {
  fixRun: (number: number) => `fix run #${number}`,
  pullRun: (pr: number) => `the fixer's run on pull request #${pr}`,
  timeline: (run: string) => `timeline of ${run}`,
  /** The app's own words about a report. */
  context: (index: number) => `what the app sent with report ${index + 1}`,
  heading: "What Kaido has on record beside the reports:",
  /** They are pointed to, and may not go in. */
  withheld: (names: string[]) =>
    `(Not given, as it is not in this organization, may hold something private, or is one too many: the timeline of ${names.join(", ")}.)`,
  noRoom: (labels: string[]) => `(Left out for length: ${labels.join(", ")}.)`,
  /** To a session that fixes. */
  rule: "- Never guess what a log or file says that you cannot open. If the fix needs it, end with needs_person and name it. Else say under `Cause` whether it is confirmed.",
} as const
