/** The words for branches: those that go, and those that sessions left. */

/** On the timeline of a fix run. */
export const CLEANED = { deleted: "Branch deleted" }

export const LEFT_BRANCHES = {
  title: "Left branches",
  count: (left: number) =>
    left === 0
      ? "None to decide about"
      : `${left} pushed by a session, without a pull request`,
  none: "No session left a branch without a pull request.",
  what: "Each has commits that are not merged. Open a pull request to have it checked and merged or closed like any other, or leave the branch as it is. Kaido deletes none of them.",
  open: "Open a pull request",
  opening: "Opening…",
  leave: "Leave it",
  leaving: "Saving…",
  see: "See what it changes",
  issue: (number: number) => `From issue ${number}`,
  last: "Last commit",
  noHeadline: "No commit message",
  changed: "The branch changed since. Look at it again.",
  gone: "That branch is not on the list any more.",
  unreadable: "Its branches could not be read.",
  truncated: "It has too many branches to read them all.",
  body: "A session pushed this branch and opened no pull request for it. An admin had it opened from Kaido, to decide whether it is merged or closed.",
}
