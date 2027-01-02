/** The words for main branches: the section, the overview and the issues. */

type Run = { sha: string; title: string; pull: number | null }

const day = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`
const commit = ({ sha, title, pull }: Run) =>
  `${sha.slice(0, 7)} ${title}${pull ? ` (pull request #${pull})` : ""}`
const short = ({ sha, pull }: Run) =>
  `${sha.slice(0, 7)}${pull ? ` (#${pull})` : ""}`

export const MAIN = {
  title: "Main branches",
  tabs: "Pull requests and branches",
  failing: "Failing on main branches",
  count: (failing: number, settled: number) =>
    failing + settled === 0
      ? "Nothing fails"
      : [
          `${failing} failing`,
          ...(settled > 0 ? [`${settled} fixed or closed since`] : []),
        ].join(" · "),
  noRepos: "Connect a GitHub repository to see its main branch here.",
  all: "All main branches",
  none: "Nothing has run on it.",
  state: { failing: "Failed", passing: "Passed", running: "Running" },
  notRunSince: "Not run since its fix",
  rerunning: "A newer run is under way",
  since: "Fails since",
  sinceCommit: (run: Run) => `First failed on ${short(run)}`,
  latest: (run: Run) => `Last run on ${short(run)}`,
  step: (step: string) => `Failed at ${step}`,
  run: "Open the run",
  unreadable: "Its main branch could not be read.",
  showingFrom: "Shown as of",
  notReadYet: "Not read yet. It is within a few minutes.",
  fix: "Fix",
  fixing: "Starting…",
  confirmMerge: (branch: string) => `Fix, then merge into ${branch}`,
  cancel: "Cancel",
  card: {
    fails: (name: string, branch: string) => `${name} fails on ${branch}`,
    failed: (name: string, branch: string) => `${name} failed on ${branch}`,
    noApp: "No app uses this repository, so it cannot be fixed from here.",
    soon: "It becomes an issue if it keeps failing and nobody seems to be on it.",
    /** A run that is under way is waited for. */
    soonRunning:
      "It becomes an issue if that one fails too and nobody seems to be on it.",
    /** Its issue was closed as fixed, and it failed after that. */
    again:
      "It failed again after its fix. Kaido opens an issue for it by itself.",
    notProven:
      "Its issue was closed as fixed, and it has not finished a run since.",
    /** Kaido may not start a run (ARCHITECTURE.md, "Main branches"). */
    nextRun:
      "Its next run settles this by itself: a failure opens the issue again. To know sooner, start a new run on GitHub.",
    underWay:
      "A newer run is under way. It settles this by itself: a failure opens the issue again.",
    issue: "Its issue:",
  },
  by: "Kaido",
}

/** What is written on the issue. Names and titles in it are untrusted. */
export const MAIN_ISSUE = {
  title: (name: string, branch: string, repo: string) =>
    `${name} fails on ${branch} of ${repo}`,
  created: "Made by Kaido: a main branch is failing",
  facts: (input: {
    title: string
    repo: string
    branch: string
    name: string
    workflow: boolean
    step: string | null
    first: Run & { finishedAt: string }
    latest: Run & { finishedAt: string; url: string | null }
    output: string | null
  }) =>
    [
      input.title,
      "",
      `Repository: ${input.repo}`,
      `Branch: ${input.branch}`,
      `${input.workflow ? "Workflow" : "Check"}: ${input.name}`,
      input.step ? `Failed at: ${input.step}` : null,
      `First failed: ${day(input.first.finishedAt)}, on ${commit(input.first)}`,
      `Last failed: ${day(input.latest.finishedAt)}, on ${commit(input.latest)}`,
      input.latest.url ? `Run: ${input.latest.url}` : null,
      input.output
        ? `\nErrors GitHub shows for it (the log itself is not read):\n${input.output}`
        : null,
    ]
      .filter((line) => line !== null)
      .join("\n"),
  reason: (since: string, step: string | null) =>
    `It has failed since ${day(since)}${step ? `, at ${step}` : ""}. The cause can be in the code, or in a setting only you can change. This closes by itself once it passes.`,
  /** Its machines failed before anything of the workflow ran. */
  setup: {
    fresh: (step: string | null) =>
      `The machine failed while it was set up${step ? ` (${step})` : ""}, before any step of the workflow ran. So the code is not the cause. A fix runs the failed jobs again, a few times at most, and changes no code. It asks first where they publish or deploy. This closes by itself once it passes.`,
    cancelled: (step: string | null) =>
      `The machine failed while it was set up${step ? ` (${step})` : ""}. The failed jobs ran again, and that was cancelled. So Kaido does not start them by itself. A fix runs them once more. This closes by itself once it passes.`,
  },
  off: "Fixing is off for this repository.",
  failedRun: (number: number) => `Fix run #${number} did not solve it.`,
  again: (run: Run) => `Failed again on ${short(run)}`,
  reopened: (run: Run) => `Reopened: it fails again on ${short(run)}`,
  passed: (run: Run) => `Closed by itself: it passes on ${short(run)}`,
  gone: "Closed by itself: this no longer runs on the branch",
}
