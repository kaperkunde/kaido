import type { ForgeCheckRun } from "@/lib/core/contracts/forge"

import { timelineOf } from "./store"

/**
 * Checks that were cancelled before they were done: by hand, by a newer run or
 * because their machines were gone. That says nothing about the change, so no
 * session looks at it. They are started again, but not without end.
 */

/** Then a person is told that something keeps cancelling them. */
export const RESTARTS_MAX = 2

/** Whether it still runs, or will by itself. */
export const isUnderWay = ({ state, stopped }: ForgeCheckRun): boolean =>
  state === "pending" && !stopped

/** Whether all that is left to wait for was cancelled. */
export function onlyStopped(
  runs: ForgeCheckRun[],
  required: string[] = [],
): boolean {
  const open = runs.filter(
    ({ name, state }) =>
      state === "pending" && (required.length === 0 || required.includes(name)),
  )
  return open.length > 0 && open.every((check) => check.stopped)
}

/** How often they were started again since then. */
export const restartsOf = (
  run: Parameters<typeof timelineOf>[0],
  event: string,
  since: Date | null,
): number =>
  timelineOf(run).filter(
    (e) => e.event === event && (!since || new Date(e.at) >= since),
  ).length
