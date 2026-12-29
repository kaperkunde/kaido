/** Read while modules load that import each other, so it imports nothing. */

export const WAIT_MARK = "KAIDO-WAIT:"

/** As long as a run waits for anything. */
export const MAX_WAIT_MS = 3 * 24 * 60 * 60_000

/** No longer waiting: what the next one starts from. */
export const NOT_OUTSIDE = {
  outsideSince: null,
  outsideAt: null,
  outsideTries: 0,
  failureKey: null,
}
