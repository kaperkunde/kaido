import { isTimeZone } from "@/lib/core/review/schedule"
import type { Db } from "@/lib/db"

import { ADMIN_EVENTS, DAILY, isAdminEvent, type AdminEvent } from "./events"

/**
 * What mail an admin gets: the daily summary unless they turn it off, and no
 * event unless they turn it on. It is each admin's own and holds for every
 * organization, as every admin sees them all.
 */

const DAILY_TIME = "08:00"

export type DailyChoice = { on: boolean; time: string; timezone: string }

/** For who has not chosen one: where triage's schedule says the team is. */
async function usualZone(db: Db): Promise<string> {
  const org = await db.organization.findFirst({
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { reviewTimezone: true },
  })
  return org && isTimeZone(org.reviewTimezone) ? org.reviewTimezone : "UTC"
}

/** Every admin with their choice. */
export async function dailyChoices(
  db: Db,
  userId?: string,
): Promise<(DailyChoice & { userId: string })[]> {
  const [users, zone] = await Promise.all([
    db.user.findMany({
      where: userId ? { id: userId } : {},
      select: { id: true, mailChoice: true },
    }),
    usualZone(db),
  ])
  return users.map(({ id, mailChoice }) => ({
    userId: id,
    on: mailChoice?.daily ?? true,
    time: mailChoice?.dailyTime ?? DAILY_TIME,
    timezone: mailChoice?.timezone ?? zone,
  }))
}

export async function mailSettings(db: Db, userId: string) {
  const [[choice], events, last] = await Promise.all([
    dailyChoices(db, userId),
    db.adminMailEvent.findMany({ where: { userId } }),
    db.adminMail.findFirst({
      where: { userId, attempts: { gt: 0 } },
      orderBy: { createdAt: "desc" },
      select: { lastError: true },
    }),
  ])
  const on = new Set(events.map(({ event }) => event))
  return {
    daily: {
      on: choice?.on ?? true,
      time: choice?.time ?? DAILY_TIME,
      timezone: choice?.timezone ?? "UTC",
    },
    events: ADMIN_EVENTS.map((event) => ({ event, on: on.has(event) })),
    lastFailed: last !== null && last.lastError !== null,
  }
}

export async function changeMailSettings(
  db: Db,
  userId: string,
  change: {
    daily?: boolean
    time?: string
    timezone?: string
    turnOn?: AdminEvent[]
    turnOff?: AdminEvent[]
  },
  now: Date,
): Promise<void> {
  const { daily, time, timezone, turnOn = [], turnOff = [] } = change
  const choice = { daily, dailyTime: time, timezone }
  // What waits to be sent is not wanted any more either.
  const unwanted = [...turnOff, ...(daily === false ? [DAILY] : [])]
  await db.$transaction([
    ...(Object.values(choice).some((value) => value !== undefined)
      ? [
          db.adminMailChoice.upsert({
            where: { userId },
            create: { userId, ...choice },
            update: choice,
          }),
        ]
      : []),
    db.adminMailEvent.createMany({
      data: turnOn.map((event) => ({ userId, event, since: now })),
      skipDuplicates: true,
    }),
    db.adminMailEvent.deleteMany({
      where: { userId, event: { in: turnOff } },
    }),
    db.adminMail.deleteMany({
      where: { userId, status: "pending", event: { in: unwanted } },
    }),
  ])
}

export type Wish = { userId: string; since: Date }

/** Who wants to hear of what. */
export async function wishes(db: Db): Promise<Map<AdminEvent, Wish[]>> {
  const wanted = new Map<AdminEvent, Wish[]>()
  for (const { userId, event, since } of await db.adminMailEvent.findMany()) {
    if (!isAdminEvent(event)) continue
    wanted.set(event, [...(wanted.get(event) ?? []), { userId, since }])
  }
  return wanted
}
