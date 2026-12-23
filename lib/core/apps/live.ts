/**
 * An archived app keeps its rows, keys and repository links, so that bringing
 * it back is one field. Whatever lists apps or works for them asks for a live
 * one with these.
 */

export const LIVE = { archivedAt: null } as const

/** The `where` for repositories that a live app uses. */
export const IN_USE = { apps: { some: { app: LIVE } } } as const

/** The `where` for issues that are worked on. One without an app yet is. */
export const OF_LIVE_APP = {
  OR: [{ appUndecided: true }, { app: LIVE }],
}
