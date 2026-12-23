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
}
