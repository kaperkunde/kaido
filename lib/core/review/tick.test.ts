import type { FakeLlm } from "@kaperkunde/ai/testing"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import {
  getReviewSchedule,
  runReviewer,
  setNextReview,
  setReviewOnArrival,
} from "@/lib/core/actions/review"
import { executeAction } from "@/lib/core/contracts/action"
import { resetEnv } from "@/lib/env"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeIssue,
  makeOrg,
  makeRepo,
  makeReport,
} from "@/test/factories"
import {
  createFakeLlm,
  resetOverrides,
  useFakes,
  useLlmEnv,
} from "@/test/fakes"

import { reviewProgress } from "./progress"
import { reviewsIdle, startReviewRun } from "./run"
import { tick } from "./tick"

const MINUTE = 60_000

describe("new issues as they come in", () => {
  let test: TestDb
  let llm: FakeLlm
  let restore: () => void
  let asked = 0
  let answer: Record<string, unknown>

  beforeAll(async () => {
    useFakes()
    test = await createTestDb()
    llm = await createFakeLlm()
    restore = useLlmEnv(llm.baseURL)
    process.env.KAIDO_SCHEDULER = "on"
    resetEnv()
  })
  afterAll(async () => {
    restore()
    resetOverrides()
    await llm.close()
    await test.close()
  })
  beforeEach(async () => {
    await test.db.organization.deleteMany()
    await test.db.jobRun.deleteMany()
    asked = 0
    answer = { kind: "hold" }
    llm.setScript(() => {
      asked++
      return {
        calls: [
          {
            name: "submit_verdict",
            args: {
              reasoning: "Because.",
              title: "Sync fails",
              publicSummary: "Sync fails.",
              ...answer,
            },
          },
        ],
      }
    })
  })

  async function setup(
    org: Parameters<typeof makeOrg>[1] = {},
    app: { alwaysReviewFixes?: boolean } = {},
  ) {
    const { id: orgId } = await makeOrg(test.db, {
      reviewFrequency: "manual",
      reviewOnArrival: true,
      askUntrusted: false,
      ...org,
    })
    const { id: appId } = await makeApp(test.db, { orgId, ...app })
    return { orgId, appId }
  }
  async function arrive(appId: string) {
    const issue = await makeIssue(test.db, { appId, reportCount: 1 })
    await makeReport(test.db, { issueId: issue.id })
    return issue
  }
  const pass = async (now = new Date()) => {
    const said = await tick(test.db, now)
    await reviewsIdle()
    return said
  }
  const statusOf = async (id: string) =>
    (await test.db.issue.findUniqueOrThrow({ where: { id } })).status
  const triggers = async () =>
    (await test.db.reviewRun.findMany({ orderBy: { startedAt: "asc" } })).map(
      (run) => run.trigger,
    )

  it("wait for the schedule until the switch is on", async () => {
    const { orgId, appId } = await setup({ reviewOnArrival: false })
    const issue = await arrive(appId)
    expect(await pass()).toBe("idle")
    expect(await statusOf(issue.id)).toBe("new")

    const ctx = {
      db: test.db,
      admin: await makeAdmin(test.db),
      orgId,
      now: new Date(),
    }
    await executeAction(setReviewOnArrival, ctx, { enabled: true })
    const progress = await reviewProgress(test.db, orgId, new Date(), [
      issue.id,
    ])
    expect(progress(issue)).toEqual({ state: "soon", at: null })
    expect(await pass()).toBe("1 started")
    expect(await statusOf(issue.id)).toBe("waiting_review")
    expect(await triggers()).toEqual(["arrival"])

    // It waits for a person now: no run is made for it.
    expect(await pass()).toBe("idle")
    await executeAction(setReviewOnArrival, ctx, { enabled: false })
    await arrive(appId)
    expect(await pass()).toBe("idle")
    expect(asked).toBe(1)
  })

  it("go to the fixer, or to a person where the app asks first", async () => {
    for (const alwaysReviewFixes of [false, true]) {
      const { orgId, appId } = await setup({}, { alwaysReviewFixes })
      const repo = await makeRepo(test.db, {
        orgId,
        appId,
        fixingEnabled: true,
      })
      answer = { kind: "fix", repoId: repo.id }
      const issue = await arrive(appId)
      await pass()
      expect(await statusOf(issue.id)).toBe(
        alwaysReviewFixes ? "waiting_review" : "fix_running",
      )
      expect(await test.db.fixRun.count({ where: { issueId: issue.id } })).toBe(
        alwaysReviewFixes ? 0 : 1,
      )
    }
  })

  it("do not ask a model that is down every minute", async () => {
    const { orgId, appId } = await setup()
    const issue = await arrive(appId)
    const up = useLlmEnv(`${llm.baseURL}/gone`)
    await pass()
    up()
    expect(await test.db.reviewRun.findMany()).toMatchObject([
      { trigger: "arrival", error: expect.stringContaining("model") },
    ])
    const now = new Date()
    expect(await pass(now)).toBe("idle")
    expect(asked).toBe(0)
    const progress = await reviewProgress(test.db, orgId, now, [issue.id])
    expect(progress(issue)).toMatchObject({ state: "scheduled" })

    expect(await pass(new Date(now.getTime() + 16 * MINUTE))).toBe("1 started")
    expect(await statusOf(issue.id)).toBe("waiting_review")
  })

  it("can be reviewed by hand meanwhile, with the switch left on", async () => {
    const { orgId, appId } = await setup()
    const issue = await arrive(appId)
    const up = useLlmEnv(`${llm.baseURL}/gone`)
    await pass()
    up()
    expect(await pass()).toBe("idle")

    const ctx = {
      db: test.db,
      admin: await makeAdmin(test.db),
      orgId,
      now: new Date(),
    }
    expect(await executeAction(runReviewer, ctx, {})).toMatchObject({
      queued: 1,
    })
    await reviewsIdle()
    expect(await statusOf(issue.id)).toBe("waiting_review")
    expect(await executeAction(getReviewSchedule, ctx, {})).toMatchObject({
      onArrival: true,
    })

    // The model works again: what comes in next does not wait.
    const next = await arrive(appId)
    expect(await pass()).toBe("1 started")
    expect(await statusOf(next.id)).toBe("waiting_review")
    expect(await triggers()).toEqual(["arrival", "manual", "arrival"])
  })

  it("are not taken twice when a person has one reviewed", async () => {
    const { orgId, appId } = await setup()
    const issue = await arrive(appId)
    const single = await test.db.reviewRun.create({
      data: { orgId, trigger: "single", pending: [issue.id] },
    })
    expect(await pass()).toBe("idle")
    const other = await arrive(appId)
    expect(await pass()).toBe("1 started")
    expect(await statusOf(other.id)).toBe("waiting_review")
    expect(await statusOf(issue.id)).toBe("new")

    // That review failed: the next look takes it.
    await test.db.reviewRun.update({
      where: { id: single.id },
      data: { finishedAt: new Date(), error: "The review failed." },
    })
    expect(await pass()).toBe("1 started")
    expect(await statusOf(issue.id)).toBe("waiting_review")
    expect(asked).toBe(2)
  })

  it("do not wait for a run over the other issues to end", async () => {
    const { orgId, appId } = await setup()
    const old = await arrive(appId)
    const long = await test.db.reviewRun.create({
      data: { orgId, trigger: "manual", pending: [old.id] },
    })
    const issue = await arrive(appId)
    expect(await pass()).toBe("1 started")
    expect(await statusOf(issue.id)).toBe("waiting_review")
    // The other run has this one in hand.
    expect(await statusOf(old.id)).toBe("new")
    expect(asked).toBe(1)
    expect(await pass()).toBe("idle")

    // One at a time of its own kind, and none over all issues beside it.
    await test.db.reviewRun.update({
      where: { id: long.id },
      data: { trigger: "arrival" },
    })
    await arrive(appId)
    expect(await pass()).toBe("idle")
    expect(
      await startReviewRun(test.db, { orgId, trigger: "manual" }),
    ).toMatchObject({ code: "CONFLICT" })
  })

  it("do not cost the scheduled run its turn", async () => {
    const { orgId, appId } = await setup({
      reviewFrequency: "hourly",
      reviewTime: "00:00",
    })
    const run = await test.db.reviewRun.create({
      data: { orgId, trigger: "arrival" },
    })
    await arrive(appId)
    expect(await pass()).toBe("idle")
    expect(await test.db.jobRun.count()).toBe(0)

    await test.db.reviewRun.update({
      where: { id: run.id },
      data: { finishedAt: new Date() },
    })
    expect(await pass()).toBe("1 started")
    expect(await triggers()).toEqual(["arrival", "schedule"])
  })

  it("are taken at the time a person planned, once", async () => {
    const { orgId, appId } = await setup({
      reviewOnArrival: false,
      reviewFrequency: "daily",
      reviewTime: "02:00",
    })
    const issue = await arrive(appId)
    const at = (time: string) => new Date(`2030-01-02T${time}:00Z`)
    const ctx = {
      db: test.db,
      admin: await makeAdmin(test.db),
      orgId,
      now: at("01:00"),
    }
    const plan = (when: string | null) =>
      executeAction(setNextReview, ctx, { at: when })
    expect(await plan("2030-01-02T00:59:00Z")).toMatchObject({
      code: "INVALID",
    })
    expect(await plan("2030-03-02T00:00:00Z")).toMatchObject({
      code: "INVALID",
    })
    // Another zone's clock: 04:00 UTC.
    expect(await plan("2030-01-02T05:00:00+01:00")).toMatchObject({
      nextAt: at("04:00").toISOString(),
    })
    expect(await executeAction(getReviewSchedule, ctx, {})).toMatchObject({
      nextAt: at("04:00").toISOString(),
      nextByHand: true,
    })

    // The daily run waits for it.
    expect(await pass(at("02:00"))).toBe("idle")
    const progress = await reviewProgress(test.db, orgId, at("02:00"), [
      issue.id,
    ])
    expect(progress(issue)).toEqual({
      state: "scheduled",
      at: at("04:00").toISOString(),
    })
    expect(await pass(at("04:00"))).toBe("1 started")
    expect(await statusOf(issue.id)).toBe("waiting_review")

    // It was the daily run too, which is next due tomorrow.
    expect(await pass(at("04:01"))).toBe("idle")
    expect(await triggers()).toEqual(["schedule"])
    expect(
      await executeAction(getReviewSchedule, { ...ctx, now: at("04:01") }, {}),
    ).toMatchObject({
      nextAt: "2030-01-03T02:00:00.000Z",
      nextByHand: false,
    })
  })

  it("follow the schedule again when the plan is dropped or was cut off", async () => {
    const planned = new Date("2030-01-02T14:00:00Z")
    const { orgId } = await setup({
      reviewOnArrival: false,
      reviewNextAt: planned,
    })
    const nextAt = async () =>
      (await test.db.organization.findUniqueOrThrow({ where: { id: orgId } }))
        .reviewNextAt
    // Claimed, and the process ended before the plan was cleared.
    await test.db.jobRun.create({
      data: {
        name: `review:${orgId}`,
        runKey: `once:${planned.toISOString()}`,
      },
    })
    expect(await pass(planned)).toBe("idle")
    expect(await nextAt()).toBeNull()

    const ctx = {
      db: test.db,
      admin: await makeAdmin(test.db),
      orgId,
      now: planned,
    }
    await executeAction(setNextReview, ctx, { at: "2030-01-03T14:00:00Z" })
    expect(await nextAt()).not.toBeNull()
    expect(await executeAction(setNextReview, ctx, { at: null })).toMatchObject(
      { nextAt: null },
    )
    expect(await nextAt()).toBeNull()
  })
})
