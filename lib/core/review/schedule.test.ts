import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { createTestDb, type TestDb } from "@/test/db"
import { makeOrg } from "@/test/factories"
import { createFakeLlm, useLlmEnv } from "@/test/fakes"

import { reviewsIdle } from "./run"
import { dueKey, type Schedule } from "./schedule"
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
})
