import type { FixRun } from "@/lib/generated/prisma/client"
import type { FixerPoll } from "@/lib/core/contracts/fixer"
import { ABANDON, BY_MESSAGE, COMMENTS, LIMIT, RESUME } from "@/lib/strings/fix"
import { FIXERS } from "@/lib/strings/fixers"

import { STARTED } from "./states"
import { timelineOf } from "./store"

/**
 * A provider can lose sight of a session's turn: then it cannot say whether
 * that works or how it ended. It may find it again, so it gets a few minutes.
 * After that the turn is over for Kaido, and what the session said and pushed
 * until then is all there is.
 */

/** For so long a session its provider cannot tell of counts as at work. */
export const UNSURE_MS = 10 * 60_000

/** After one of these it is looked at anew. */
const ANEW: string[] = [
  STARTED,
  RESUME.resumed,
  LIMIT.resumed,
  ABANDON.completing,
  COMMENTS.sentAfterTurn,
  FIXERS.turnFound,
  BY_MESSAGE.asked,
]

/**
 * The poll as it is to be read, in a state that says what to do. `event`: what
 * the timeline has to keep, so that the next look knows since when. `lost`: its
 * turn is given up, so only words that are an end Kaido knows make it a result.
 */
export function readLost<Poll extends FixerPoll>(
  run: Pick<FixRun, "timeline">,
  poll: Poll,
  now: Date,
): { poll: Poll; event?: string; lost: boolean } {
  const last = timelineOf(run).findLast(
    ({ event }) => event === FIXERS.turnUnsure || ANEW.includes(event),
  )
  const since = last?.event === FIXERS.turnUnsure ? Date.parse(last.at) : null
  if (poll.state !== "unknown") {
    return {
      poll,
      lost: false,
      ...(since === null ? {} : { event: FIXERS.turnFound }),
    }
  }
  if (since !== null && now.getTime() - since >= UNSURE_MS) {
    return { poll: { ...poll, state: "turn_ended" }, lost: true }
  }
  return {
    poll: { ...poll, state: "working" },
    lost: false,
    ...(since === null ? { event: FIXERS.turnUnsure } : {}),
  }
}
