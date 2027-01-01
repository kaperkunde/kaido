/** Read while modules load that import each other, so it imports nothing. */

/** What is known of the runs on a pull request, to count its tries. */
export const TRIED = {
  title: true,
  state: true,
  trigger: true,
  attempts: true,
  worked: true,
  fresh: true,
  startSha: true,
  headSha: true,
  closeWhy: true,
  holdWhy: true,
  waitingForIssueId: true,
  waitsUntil: true,
  createdAt: true,
} as const
