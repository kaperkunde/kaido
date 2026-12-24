import type { FakeLlm } from "@kaperkunde/ai/testing"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { setReviewOnArrival } from "@/lib/core/actions/review"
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
import { reviewsIdle } from "./run"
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
    const progress = await reviewProgress(test.db, orgId, new Date())
    expect(progress(issue)).toEqual({ state: "soon", at: null })
    expect(await pass()).toBe("1 started")
    expect(await statusOf(issue.id)).toBe("open")
    expect(await triggers()).toEqual(["arrival"])

    // One held is for the schedule, and without news no run is made.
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
    const progress = await reviewProgress(test.db, orgId, now)
    expect(progress(issue)).toMatchObject({ state: "scheduled" })

    expect(await pass(new Date(now.getTime() + 16 * MINUTE))).toBe("1 started")
    expect(await statusOf(issue.id)).toBe("open")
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
})
