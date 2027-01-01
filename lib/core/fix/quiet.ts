import type { FixerPoll } from "@/lib/core/contracts/fixer"

/**
 * A session can be done and still be reported as working, for hours. Its own
 * words tell: the task has it end with a message Kaido knows, and one at work
 * says or does something after that.
 */

/** This long after such a message, with nothing newer, the turn has ended. */
export const QUIET_MS = 10 * 60_000

/** Whether its last words are from after all of these. */
export function saidAfter(
  { lastMessage }: FixerPoll,
  since: (Date | null)[],
): boolean {
  const at = Date.parse(lastMessage?.at ?? "")
  return since.every((time) => time === null || at > time.getTime())
}

/**
 * The poll as it is to be read. `finished`: its last words are an end Kaido
 * knows. `since`: when the session was told something or stopped on the usage
 * limit; words from before that are not its last. Without a time they prove
 * nothing.
 */
export function readQuiet<Poll extends FixerPoll>(
  poll: Poll,
  finished: boolean,
  since: (Date | null)[],
  now: Date,
): Poll {
  if (poll.state !== "working" || !finished) return poll
  const at = Date.parse(poll.lastMessage?.at ?? "")
  const over = now.getTime() - at >= QUIET_MS && saidAfter(poll, since)
  return over ? { ...poll, state: "turn_ended" } : poll
}
