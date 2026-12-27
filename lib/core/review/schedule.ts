import { env } from "@/lib/env"
import type {
  Organization,
  ReviewFrequency,
} from "@/lib/generated/prisma/client"

/** When an organization's review is due, in its own time zone. */

export type Schedule = {
  reviewFrequency: ReviewFrequency
  reviewTime: string
  reviewWeekday: number
  reviewTimezone: string
  /** One run at a time a person chose. The rest of the schedule waits for it. */
  reviewNextAt?: Date | null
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
  const { reviewFrequency, reviewTimezone, reviewNextAt } = schedule
  // However late: it is wanted once, and stays until it has run.
  if (reviewNextAt) {
    return now >= reviewNextAt ? `once:${reviewNextAt.toISOString()}` : null
  }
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

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * MINUTE_MS

/** How far a zone's wall clock is ahead of UTC. */
function offset(zone: string, at: Date): number {
  const { date, hour, minute } = local(zone, at)
  const wall =
    Date.parse(`${date}T00:00:00Z`) + (hour * 60 + minute) * MINUTE_MS
  return wall - Math.floor(at.getTime() / MINUTE_MS) * MINUTE_MS
}

/** The first planned time after `now`, or null without a schedule. */
export function nextDue(schedule: Schedule, now: Date): Date | null {
  const { reviewFrequency, reviewTimezone: zone, reviewNextAt } = schedule
  if (reviewNextAt && reviewNextAt > now) return reviewNextAt
  if (reviewFrequency === "manual") return null
  const [hours = 0, minutes = 0] = schedule.reviewTime.split(":").map(Number)
  const today = local(zone, now)

  if (reviewFrequency === "hourly") {
    const wait = (minutes - today.minute + 60) % 60 || 60
    const minute = Math.floor(now.getTime() / MINUTE_MS)
    return new Date((minute + wait) * MINUTE_MS)
  }

  const planned = hours * 60 + minutes
  for (let ahead = 0; ahead <= 8; ahead++) {
    const midnight = Date.parse(`${today.date}T00:00:00Z`) + ahead * DAY_MS
    const day = new Date(midnight)
    if (
      reviewFrequency === "weekly" &&
      day.getUTCDay() !== schedule.reviewWeekday
    ) {
      continue
    }
    // Where the clock changes that day, the offsets around it differ. The
    // first moment at or past the planned time is when dueKey turns due.
    const wall = midnight + planned * MINUTE_MS
    const times = [-DAY_MS, DAY_MS]
      .map((side) => new Date(wall - offset(zone, new Date(wall + side))))
      .filter((time) => {
        const there = local(zone, time)
        return (
          there.date === day.toISOString().slice(0, 10) &&
          there.hour * 60 + there.minute >= planned
        )
      })
      .sort((a, b) => a.getTime() - b.getTime())
    if (times[0] && times[0] > now) return times[0]
  }
  return null
}

/** An organization's schedule, as the actions return it. */
export function scheduleView(org: Organization, now: Date) {
  const next =
    env().KAIDO_SCHEDULER === "off"
      ? null
      : (org.reviewNextAt ?? nextDue(org, now))
  return {
    frequency: org.reviewFrequency,
    time: org.reviewTime,
    weekday: org.reviewWeekday,
    timezone: org.reviewTimezone,
    onArrival: org.reviewOnArrival,
    nextAt: next?.toISOString() ?? null,
    nextByHand: next !== null && org.reviewNextAt !== null,
  }
}
