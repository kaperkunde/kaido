import type { FixRun } from "@/lib/generated/prisma/client"
import { ABANDON, BY_MESSAGE, COMMENTS, LIMIT, RESUME } from "@/lib/strings/fix"

import { STARTED } from "./states"
import { timelineOf } from "./store"

/**
 * When a session asked Kaido in a message (`message-call.ts`), from the
 * timeline of its run. An entry is written before the answer is sent, and the
 * session counts as started again from the moment it was.
 */

/** After one of these it has something else to react to. */
const BEGINS: string[] = [
  STARTED,
  RESUME.resumed,
  LIMIT.resumed,
  ABANDON.completing,
  COMMENTS.sentAfterTurn,
]

type Run = Pick<FixRun, "timeline" | "startedAt">

const sinceBegun = (run: Run) => {
  const all = timelineOf(run)
  return all
    .slice(all.findLastIndex(({ event }) => BEGINS.includes(event)) + 1)
    .filter(({ event }) => event === BY_MESSAGE.asked)
}

/** How often the run's sessions did. */
export const timesAsked = (run: Run): number =>
  timelineOf(run).filter(({ event }) => event === BY_MESSAGE.asked).length

/** Since when it has been asking, turn after turn. Null: it has not. */
export function askingSince(run: Run): Date | null {
  const [first] = sinceBegun(run)
  return first ? new Date(first.at) : null
}

/**
 * The last thing it did was to ask: what, when, and whether the answer was
 * sent.
 */
export function lastAsked(
  run: Run,
): { call: string; at: Date; sent: boolean } | null {
  const last = sinceBegun(run).at(-1)
  if (!last) return null
  const at = new Date(last.at)
  return {
    call: last.call ?? "",
    at,
    sent: run.startedAt !== null && run.startedAt >= at,
  }
}
