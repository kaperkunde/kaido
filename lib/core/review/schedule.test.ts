import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { createTestDb, type TestDb } from "@/test/db"
import { makeOrg } from "@/test/factories"
import { createFakeLlm, useLlmEnv } from "@/test/fakes"

import { reviewsIdle } from "./run"
import { dueKey, nextDue, type Schedule } from "./schedule"
import { tick } from "./tick"

const daily: Schedule = {
  reviewFrequency: "daily",
  reviewTime: "02:00",
  reviewWeekday: 1,
  reviewTimezone: "Europe/Amsterdam",
}

describe("the schedule", () => {
  it("is due in the organization's time zone", () => {
    // 02:00 in Amsterdam is 01:00 UTC in winter.
    expect(dueKey(daily, new Date("2026-12-22T00:59:00Z"))).toBeNull()
    expect(dueKey(daily, new Date("2026-12-22T01:00:00Z"))).toBe("2026-12-22")
    expect(dueKey(daily, new Date("2026-12-22T09:00:00Z"))).toBeNull()
  })

  it("makes up a late evening run after midnight", () => {
    const late = { ...daily, reviewTime: "23:30", reviewTimezone: "UTC" }
    expect(dueKey(late, new Date("2026-12-23T00:10:00Z"))).toBe("2026-12-22")
  })

  it("keeps to the weekday and the hour", () => {
    const weekly = { ...daily, reviewFrequency: "weekly" as const }
    // 21 Dec 2026 is a Monday.
    expect(dueKey(weekly, new Date("2026-12-21T01:00:00Z"))).toBe("2026-12-21")
    expect(dueKey(weekly, new Date("2026-12-22T01:00:00Z"))).toBeNull()
    const hourly = { ...daily, reviewFrequency: "hourly" as const }
    expect(dueKey(hourly, new Date("2026-12-22T01:00:00Z"))).toBe(
      "2026-12-22T02",
    )
    const manual = { ...daily, reviewFrequency: "manual" as const }
    expect(dueKey(manual, new Date("2026-12-22T01:00:00Z"))).toBeNull()
  })
})

describe("the next planned time", () => {
  const next = (schedule: Partial<Schedule>, now: string) =>
    nextDue({ ...daily, ...schedule }, new Date(now))?.toISOString()

  it("is later today, or else tomorrow", () => {
    expect(next({}, "2026-12-22T00:59:30Z")).toBe("2026-12-22T01:00:00.000Z")
    expect(next({}, "2026-12-22T01:00:00Z")).toBe("2026-12-23T01:00:00.000Z")
  })

  it("keeps to the weekday and the hour", () => {
    const weekly = { reviewFrequency: "weekly" as const }
    expect(next(weekly, "2026-12-21T02:00:00Z")).toBe(
      "2026-12-28T01:00:00.000Z",
    )
    const hourly = { reviewFrequency: "hourly" as const, reviewTime: "02:15" }
    expect(next(hourly, "2026-12-22T10:05:20Z")).toBe(
      "2026-12-22T10:15:00.000Z",
    )
    expect(next(hourly, "2026-12-22T10:15:00Z")).toBe(
      "2026-12-22T11:15:00.000Z",
    )
    expect(next({ reviewFrequency: "manual" }, "2026-12-22T10:00:00Z")).toBe(
      undefined,
    )
  })

  it.each([
    ["Europe/Amsterdam", "2026-03-28T12:00:00Z"],
    ["Europe/Amsterdam", "2026-10-24T12:00:00Z"],
    ["America/New_York", "2026-03-07T12:00:00Z"],
    ["America/New_York", "2026-10-31T12:00:00Z"],
  ])("is when the run becomes due where clocks change: %s %s", (zone, now) => {
    const schedule = { ...daily, reviewTimezone: zone }
    const at = nextDue(schedule, new Date(now))!
    const key = dueKey(schedule, at)
    expect(key).not.toBeNull()
    expect(dueKey(schedule, new Date(at.getTime() - 60_000))).not.toBe(key)
  })
})

describe("the review tick", () => {
  let test: TestDb
  beforeAll(async () => {
    test = await createTestDb()
  })
  afterAll(() => test.close())

  it("starts one run per period", async () => {
    const llm = await createFakeLlm()
    const restore = useLlmEnv(llm.baseURL)
    try {
      await makeOrg(test.db, { reviewTime: "02:00", reviewTimezone: "UTC" })
      expect(await tick(test.db, new Date("2026-12-22T02:00:00Z"))).toBe(
        "1 started",
      )
      await reviewsIdle()
      expect(await tick(test.db, new Date("2026-12-22T02:01:00Z"))).toBe("idle")
      expect(await test.db.reviewRun.count()).toBe(1)
    } finally {
      restore()
      await llm.close()
    }
  })

  it("waits for a run planned by hand, and then goes on", () => {
    const planned = new Date("2026-12-23T14:00:00Z")
    const once = { ...daily, reviewNextAt: planned }
    // The daily time comes and goes in between.
    expect(dueKey(once, new Date("2026-12-23T01:00:00Z"))).toBeNull()
    expect(nextDue(once, new Date("2026-12-22T12:00:00Z"))).toEqual(planned)
    expect(dueKey(once, planned)).toBe("once:2026-12-23T14:00:00.000Z")
    // Also when nothing ran for days, and without a schedule.
    const manual = { ...once, reviewFrequency: "manual" as const }
    expect(dueKey(manual, new Date("2026-12-27T00:00:00Z"))).toMatch(/^once:/)
    expect(nextDue(once, planned)?.toISOString()).toBe(
      "2026-12-24T01:00:00.000Z",
    )
  })
})
