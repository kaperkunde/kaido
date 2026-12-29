import type { FixerPoll } from "@/lib/core/contracts/fixer"

/**
 * Reads that the Claude account is out of usage: from what the session's
 * record says, or from the line Claude Code leaves where it stopped. A session
 * could write such a line itself; all it would get is a pause.
 */

/** What is known of a limit when it is met. */
export type Limit = {
  /** When it resets, as the session's record says. */
  resetsAt: Date | null
  /** The same, read from the words. Their clock is taken to be UTC. */
  saidReset: Date | null
}

// "You've used 85% of …" is a warning and "… · wrapping up" still works on.
const WORDS =
  "you['’]ve (?:hit|reached) your [\\w'’ -]{0,40}limit\\b|you['’]re out of (?:extra usage|usage)|(?:claude (?:ai )?)?usage limit reached(?!\\s*·\\s*wrapping)|credit balance is too low"
const SAID = new RegExp(`^(?:api error: )?(?:${WORDS})`, "i")
const IN_ERROR = new RegExp(WORDS, "i")

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]
const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ")
const RESETS =
  /\bresets (?:(sun|mon|tue|wed|thu|fri|sat)[a-z]*,? )?(?:([a-z]{3}) (\d{1,2})(?:,| at)? )?(?:at )?(\d{1,2})(?::(\d{2}))?\s?(am|pm)(?: \(([^)]+)\))?/i

/** "resets 3:45pm", "resets Mon 12:00am": the first such time after `from`. */
export function resetIn(text: string, from: Date): Date | null {
  const found = RESETS.exec(text)
  if (!found) return null
  const [, day, month, date, hour, minute = "0", half, zone] = found
  if (zone && !/^(utc|gmt)$/i.test(zone)) return null
  const hours = (Number(hour) % 12) + (half!.toLowerCase() === "pm" ? 12 : 0)
  if (Number(hour) > 12 || Number(minute) > 59) return null
  const at = new Date(from)
  at.setUTCHours(hours, Number(minute), 0, 0)
  if (month) {
    const index = MONTHS.indexOf(month.toLowerCase())
    if (index < 0) return null
    at.setUTCMonth(index, Number(date))
    // Next January, said in December.
    if (from.getTime() - at.getTime() > 180 * 24 * 60 * 60_000) {
      at.setUTCFullYear(at.getUTCFullYear() + 1)
    }
    // A limit resets after it was met.
    return at > from ? at : null
  }
  const wanted = day ? DAYS.indexOf(day.toLowerCase()) : null
  while (at <= from || (wanted !== null && at.getUTCDay() !== wanted)) {
    at.setUTCDate(at.getUTCDate() + 1)
  }
  return at
}

/** The limit in a refusal of the fixer: a start or a message. */
export function limitInError(message: string, now: Date): Limit | null {
  return IN_ERROR.test(message)
    ? { resetsAt: null, saidReset: resetIn(message, now) }
    : null
}

const timeOf = (at: string | undefined): Date | null => {
  const time = at ? new Date(at) : null
  return time && !Number.isNaN(time.getTime()) ? time : null
}

/** The limit the session's record names, while it lasts. */
export function recordedLimit(poll: FixerPoll, now: Date): Limit | null {
  const until = timeOf(poll.limitedUntil)
  if (until && until > now) return { resetsAt: until, saidReset: null }
  return poll.limited ? { resetsAt: null, saidReset: null } : null
}

/**
 * Whether a turn ended on the limit. `finished`: its last words are an end
 * Kaido knows, so they count, whatever the record says of the account.
 */
export function endedOnLimit(
  poll: FixerPoll,
  finished: boolean,
  now: Date,
): Limit | null {
  const recorded = recordedLimit(poll, now)
  const last = poll.lastMessage
  if (last && SAID.test(last.text.trim())) {
    return {
      resetsAt: recorded?.resetsAt ?? null,
      saidReset: resetIn(last.text, timeOf(last.at) ?? now),
    }
  }
  return finished ? null : recorded
}

/**
 * Whether only the record speaks of a limit. That is the account's, so it says
 * nothing of this session: one that pushed its work is done, and what comes
 * next needs no usage.
 */
export const onlyRecorded = (
  poll: FixerPoll,
  finished: boolean,
  now: Date,
): boolean =>
  endedOnLimit(poll, finished, now) !== null &&
  endedOnLimit(poll, true, now) === null

/** Whether these are Claude Code's words for a limit. */
export const saysLimit = (text: string) => SAID.test(text.trim())

/** Whether the session worked on by itself after it had stopped on the limit. */
export function wentOnAlone(poll: FixerPoll, since: Date): boolean {
  if (poll.state === "working") return true
  const at = timeOf(poll.lastMessage?.at)
  return at !== null && at > since && !saysLimit(poll.lastMessage!.text)
}
