import type { ReviewFrequency } from "@/lib/generated/prisma/client"

/** When an organization's review is due, in its own time zone. */

export type Schedule = {
  reviewFrequency: ReviewFrequency
  reviewTime: string
  reviewWeekday: number
  reviewTimezone: string
}

/** How long after its time a missed run is still made up. */
const LATE_MINUTES = 6 * 60

export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone })
    return true
  } catch {
    return false
  }
}

/** The wall clock in a zone. */
function local(zone: string, at: Date) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: isTimeZone(zone) ? zone : "UTC",
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  )
  const date = `${parts.year}-${parts.month}-${parts.day}`
  return {
    date,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    weekday: new Date(`${date}T00:00:00Z`).getUTCDay(),
  }
}

/** The key of the period that is due now, or null. One run per key. */
export function dueKey(schedule: Schedule, now: Date): string | null {
  const { reviewFrequency, reviewTimezone } = schedule
  if (reviewFrequency === "manual") return null
  const [hours = 0, minutes = 0] = schedule.reviewTime.split(":").map(Number)
  const today = local(reviewTimezone, now)

  if (reviewFrequency === "hourly") {
    if (today.minute < minutes) return null
    return `${today.date}T${String(today.hour).padStart(2, "0")}`
  }

  const at = today.hour * 60 + today.minute
  const planned = hours * 60 + minutes
  // A time late in the evening is made up after midnight.
  const day =
    at >= planned
      ? today
      : local(reviewTimezone, new Date(now.getTime() - 24 * 60 * 60 * 1000))
  const late = at >= planned ? at - planned : at + 24 * 60 - planned
  if (late >= LATE_MINUTES) return null
  if (reviewFrequency === "weekly" && day.weekday !== schedule.reviewWeekday) {
    return null
  }
  return day.date
}
