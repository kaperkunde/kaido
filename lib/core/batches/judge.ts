import type { ForgeCheckRun } from "@/lib/core/contracts/forge"
import { allQueued, checkTime, MAX_QUEUE_MS } from "@/lib/core/fix/free-machine"
import { CI_SETTLE_MS, NO_CHECKS_MS } from "@/lib/core/fix/machine"

export type Judged =
  | { state: "running"; busy: boolean; queued: boolean }
  | { state: "passed" }
  /** `timedOut`: they did not finish. */
  | { state: "failed"; failing: ForgeCheckRun[]; timedOut: boolean }
  /** Slow checks that were skipped, or any that has to run and did not start. */
  | { state: "never"; names: string[] }
  | { state: "no_machine" }

/**
 * How the checks on a batch's commit stand. Every slow check has to have run
 * there: one that was skipped is one that is missing. A required one has to
 * show (`leftOut` looks at those that were skipped). The times are those of
 * any other wait for checks (lib/core/fix/free-machine.ts).
 */
export function judgeBatch(
  runs: ForgeCheckRun[],
  {
    slow,
    required,
    limitMs,
  }: { slow: string[]; required: string[]; limitMs: number },
  at: { now: Date; testingAt: Date; runningAt: Date; busyAt: Date },
): Judged {
  const since = (from: Date) => at.now.getTime() - from.getTime()
  const live = runs.filter(
    ({ name, skipped }) =>
      !skipped &&
      (required.length === 0 || required.includes(name) || slow.includes(name)),
  )
  const failing = live.filter(({ state }) => state === "failed")
  if (failing.length > 0) return { state: "failed", failing, timedOut: false }
  const open = live.filter(({ state }) => state === "pending")
  if (open.length > 0) {
    const queued = allQueued(live, [])
    if (queued && since(at.testingAt) >= MAX_QUEUE_MS) {
      return { state: "no_machine" }
    }
    const time = { since: at.runningAt, now: at.now, limitMs }
    const late = checkTime(runs, time).late.filter((run) => open.includes(run))
    if (late.length > 0) {
      return {
        state: "failed",
        failing: late.map(({ name, url, suiteId }) => ({
          name,
          url,
          suiteId,
          state: "failed" as const,
        })),
        timedOut: true,
      }
    }
    return { state: "running", busy: true, queued }
  }
  const names = [
    ...new Set([
      ...slow.filter((name) => !live.some((run) => run.name === name)),
      ...required.filter((name) => !runs.some((run) => run.name === name)),
    ]),
  ]
  if (names.length > 0) {
    // A job that needs another one shows only when that is done.
    return since(at.busyAt) >= NO_CHECKS_MS
      ? { state: "never", names }
      : { state: "running", busy: false, queued: false }
  }
  // A job can still show right after the push.
  return since(at.testingAt) < CI_SETTLE_MS
    ? { state: "running", busy: false, queued: false }
    : { state: "passed" }
}

/**
 * Required checks that were skipped on the batch's commit and ran on a member's
 * own. A workflow may skip a job that has nothing to do, but not only here.
 */
export const leftOut = (
  runs: ForgeCheckRun[],
  members: ForgeCheckRun[][],
  required: string[],
): string[] => {
  const ran = (list: ForgeCheckRun[], name: string) =>
    list.some((run) => run.name === name && !run.skipped)
  return required.filter(
    (name) => !ran(runs, name) && members.some((list) => ran(list, name)),
  )
}

/** How one check stands on a commit. Skipped says nothing. */
export function standsAt(
  runs: ForgeCheckRun[],
  name: string,
): "passed" | "failed" | "unknown" {
  const live = runs.filter((run) => run.name === name && !run.skipped)
  if (live.some(({ state }) => state === "failed")) return "failed"
  return live.length > 0 && live.every(({ state }) => state === "passed")
    ? "passed"
    : "unknown"
}
