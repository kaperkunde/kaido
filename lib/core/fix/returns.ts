import type { FixRun } from "@/lib/generated/prisma/client"
import { CHECKS, MACHINE, OUTSIDE, RESUME } from "@/lib/strings/fix"

import {
  failureKey,
  FAILURES_MAX,
  mayRetry,
  type FailedCheck,
  type Failure,
} from "./failures"
import { eventAt, timelineOf, type TimelineEntry } from "./store"

/**
 * What came back to a run's session before Kaido could merge: failed checks and
 * conflicts. The timeline holds them, with what was done about each.
 */

/** The timeline event for a branch with something new to judge. */
export const PUSHED = "Branch pushed"

/** A failure as the timeline keeps it. */
export const failed = (checks: FailedCheck[]) => ({
  failed: { key: failureKey(checks), checks },
})

type Return = Failure & { key: string; clash: boolean; index: number }

const isReturn = ({ event }: TimelineEntry) =>
  event === CHECKS.sentBack || event === CHECKS.clashed

/** Everything that was sent back to the session, oldest first. */
export function returnsOf(run: Pick<FixRun, "timeline">): Return[] {
  const entries = timelineOf(run)
  return entries.flatMap((entry, index) => {
    if (!isReturn(entry)) return []
    const rest = entries.slice(index + 1)
    const next = rest.findIndex(isReturn)
    const turn = next < 0 ? rest : rest.slice(0, next)
    return {
      index,
      clash: entry.event === CHECKS.clashed,
      // Without one, from before it was kept: like no other.
      key: entry.failed?.key ?? `at ${index}`,
      checks: entry.failed?.checks ?? [
        {
          name: entry.detail ?? entry.event,
          url: null,
          step: null,
          error: null,
        },
      ],
      tried: turn.findLast((row) => row.said)?.said ?? null,
    }
  })
}

/** Somebody on the team said how to go on. */
const byPerson = ({ event }: TimelineEntry) =>
  event === RESUME.waited ||
  [RESUME.answered(), RESUME.commented("")].some((said) =>
    event.startsWith(said),
  )

export type Refusal = "same" | "often" | "nothing" | null

/**
 * Why this failure goes to a person and not back to the session, or null. Not
 * back when it is the same as the last one, or when the last turn pushed
 * nothing, as the same commit would fail again. What a person said since may
 * have taken the cause away, so counting starts there.
 */
export function mayNotReturn(
  run: Pick<FixRun, "timeline" | "sessionId">,
  failure: { key: string; clash?: boolean },
): Refusal {
  if (!run.sessionId) return "nothing"
  const entries = timelineOf(run)
  const since = entries.findLastIndex(byPerson)
  const counted = returnsOf(run).filter(({ index }) => index > since)
  const last = counted.at(-1)
  if (
    last &&
    // One that waited for something outside the code had nothing to push.
    entries.findLastIndex(({ event }) =>
      [PUSHED, OUTSIDE.waits].includes(event),
    ) < last.index
  ) {
    return "nothing"
  }
  if (counted.length + 1 >= FAILURES_MAX) return "often"
  // A conflict in between makes two failures of one check no less the same.
  const alike = counted.filter(({ clash }) => clash === Boolean(failure.clash))
  return mayRetry([...alike.map(({ key }) => key), failure.key]) ? null : "same"
}

/** Its checks came back while a person had it for its protected files. */
export const staysForPerson = (run: Pick<FixRun, "timeline">): boolean =>
  timelineOf(run).some(({ forPerson }) => forPerson)

/** What the session has yet to be told of, and what came back before it. */
export function untold(
  run: Pick<FixRun, "timeline">,
): { now: Return; before: Return[] } | null {
  const last = timelineOf(run).findLast(
    (entry) => isReturn(entry) || entry.event === RESUME.resumed,
  )
  if (!last || !isReturn(last)) return null
  const all = returnsOf(run)
  return { now: all.at(-1)!, before: all.slice(0, -1) }
}

/**
 * Whether it may be what came back before. Conflicts are only with the same
 * commits of the branch it goes into; checks can fail for one cause in many
 * ways, so any that failed before count.
 */
export const isRepeat = ({
  now,
  before,
}: {
  now: Return
  before: Return[]
}): boolean =>
  before.some(
    ({ clash, key }) => clash === now.clash && (!clash || key === now.key),
  )

/**
 * The branch the session was told to merge into its own, to solve a conflict,
 * or that Kaido brought in to test a late run on the newest code. The work then holds what is on it, and only goes there.
 */
export function tookOver(
  run: Pick<FixRun, "timeline" | "targetBranch">,
): string | null {
  return returnsOf(run).some(({ clash }) => clash) ||
    eventAt(run, MACHINE.updated)
    ? run.targetBranch
    : null
}
