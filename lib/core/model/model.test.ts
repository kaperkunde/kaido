import type { FakeLlm } from "@kaperkunde/ai/testing"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { getModelUsage } from "@/lib/core/actions/model"
import { getReviewSchedule } from "@/lib/core/actions/review"
import { executeAction } from "@/lib/core/contracts/action"
import { modelPaused } from "@/lib/core/pulls/opinion"
import { reviewProgress } from "@/lib/core/review/progress"
import { reviewIssue, reviewsIdle, startReviewRun } from "@/lib/core/review/run"
import { tick } from "@/lib/core/review/tick"
import { resetEnv } from "@/lib/env"
import { MODEL } from "@/lib/strings/model"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeIssue,
  makeOrg,
  makeReport,
} from "@/test/factories"
import {
  createFakeLlm,
  resetOverrides,
  useFakes,
  useLlmEnv,
} from "@/test/fakes"

import { modelError } from "./failure"
import { lookAtModel } from "./look"
import { modelFailed, modelStop, modelWorked } from "./state"

const MINUTE = 60_000
const apiError = (statusCode: number) => ({
  name: "AI_APICallError",
  statusCode,
})
const SECRET_TEXT = "the reporter's own words"

describe("why the model could not be asked", () => {
  const api = (statusCode?: number, message = "", responseBody?: string) => ({
    name: "AI_APICallError",
    statusCode,
    message,
    responseBody,
  })
  it.each([
    ["budget", api(402)],
    ["budget", api(400, "Your credit balance is too low")],
    ["budget", api(400, "You have reached your specified API usage limits.")],
    ["budget", api(403, "Insufficient credits")],
    ["budget", api(403, "The monthly budget of this key is used up")],
    ["budget", api(403, "Key limit exceeded (total limit)")],
    ["budget", api(403, "No", '{"error":{"code":"insufficient_quota"}}')],
    ["budget", api(400, "Budget has been exceeded! Max budget: 5")],
    ["budget", api(400, "No", '{"error":{"type":"budget_exceeded"}}')],
    ["budget", api(429, "No", '{"error":{"type":"budget_exceeded"}}')],
    ["budget", api(429, "Over it", '{"error":{"code":"insufficient_quota"}}')],
    ["key", api(401)],
    ["key", api(403, "Not allowed")],
    ["rate", api(429)],
    ["rate", api(429, "Quota exceeded for requests per minute")],
    ["outage", api(503)],
    ["outage", api(529)],
    ["outage", api()],
    ["outage", new DOMException("late", "TimeoutError")],
    ["refused", api(400, "Bad request")],
    ["refused", api(400, "The thinking budget must be at least 1024")],
    ["refused", api(404)],
    ["refused", new Error("429")],
  ])("reads %s", (reason, thrown) => {
    expect(modelError(thrown).reason).toBe(reason)
    expect(
      modelError({ name: "AI_RetryError", lastError: thrown }).reason,
    ).toBe(reason)
  })

  it("knows when there is only no room", () => {
    for (const status of [402, 429, 529]) {
      expect(modelError(api(status)).noRoom).toBe(true)
    }
    for (const status of [400, 401, 500]) {
      expect(modelError(api(status)).noRoom).toBe(false)
    }
  })
})

describe("a model that cannot be asked", () => {
  let test: TestDb
  let llm: FakeLlm
  let restore: () => void
  let fakes: ReturnType<typeof useFakes>
  let logged: ReturnType<typeof vi.spyOn>
  const real = globalThis.fetch
  /** What the provider answers instead, or null while it works. */
  let broken: { status: number; message?: string } | null
  let asked = 0

  beforeAll(async () => {
    test = await createTestDb()
    llm = await createFakeLlm({
      usage: { promptTokens: 100, completionTokens: 7 },
    })
    restore = useLlmEnv(llm.baseURL)
    process.env.KAIDO_SCHEDULER = "on"
    resetEnv()
  })
  afterAll(async () => {
    restore()
    await llm.close()
    await test.close()
  })
  beforeEach(async () => {
    await test.db.organization.deleteMany()
    await test.db.user.deleteMany()
    await test.db.modelState.deleteMany()
    await test.db.modelUsage.deleteMany()
    fakes = useFakes()
    broken = null
    asked = 0
    logged = vi.spyOn(console, "error").mockImplementation(() => {})
    vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => {
      const to = String(url instanceof Request ? url.url : url)
      if (!to.startsWith(llm.baseURL)) return real(url, init)
      asked++
      return broken
        ? Promise.resolve(
            Response.json(
              { error: { message: broken.message ?? SECRET_TEXT } },
              // Its own retries should not take the test's time.
              { status: broken.status, headers: { "retry-after-ms": "1" } },
            ),
          )
        : real(url, init)
    })
    llm.setScript((request) =>
      request.tools.length === 0
        ? { text: "OK" }
        : {
            calls: [
              {
                name: "submit_verdict",
                args: {
                  kind: "hold",
                  reasoning: "Because.",
                  title: "Sync fails",
                  publicSummary: "Sync fails.",
                },
              },
            ],
          },
    )
  })
  afterEach(() => {
    vi.restoreAllMocks()
    resetOverrides()
  })

  async function setup(
    issues = 5,
    org: Parameters<typeof makeOrg>[1] = { reviewFrequency: "manual" },
  ) {
    const admins = [await makeAdmin(test.db), await makeAdmin(test.db)]
    const { id: orgId } = await makeOrg(test.db, org)
    const { id: appId } = await makeApp(test.db, { orgId })
    const ids: string[] = []
    for (let i = 0; i < issues; i++) {
      const issue = await makeIssue(test.db, { appId, reportCount: 1 })
      await makeReport(test.db, { issueId: issue.id, text: SECRET_TEXT })
      ids.push(issue.id)
    }
    const ctx = { db: test.db, admin: admins[0]!, orgId, now: new Date() }
    return { orgId, ids, ctx }
  }
  async function review(orgId: string, trigger: "manual" | "schedule") {
    const run = await startReviewRun(test.db, { orgId, trigger })
    if (!run.ok) throw new Error(run.message)
    return run.done
  }
  const unreviewed = () => test.db.issue.count({ where: { status: "new" } })
  const pass = async (now: Date) => {
    const said = await tick(test.db, now)
    await reviewsIdle()
    return said
  }

  it.each([
    [402, "budget", 1],
    [401, "key", 1],
  ] as const)(
    "stops at the first %i, and tells each admin once",
    async (status, reason, calls) => {
      const { orgId, ctx } = await setup()
      broken = { status }
      const run = await review(orgId, "manual")
      expect(asked).toBe(calls)
      expect(run).toMatchObject({ cutOff: true, issuesReviewed: 0 })
      expect(run.error).toContain(MODEL.trouble[reason])
      await review(orgId, "manual")

      expect(fakes.mail).toHaveLength(2)
      expect(new Set(fakes.mail.map((mail) => mail.to)).size).toBe(2)
      expect(fakes.mail[0]!.paragraphs).toContain(MODEL.trouble[reason])
      expect(await executeAction(getReviewSchedule, ctx, {})).toMatchObject({
        stopped: { reason, status, message: MODEL.trouble[reason] },
      })
      const said = JSON.stringify([logged.mock.calls, fakes.mail, run.error])
      expect(said).toContain(`${reason} (HTTP ${status})`)
      expect(said).not.toContain(SECRET_TEXT)
      expect(said).not.toContain("test-key")
    },
  )

  it.each([
    [429, "rate"],
    [503, "outage"],
  ] as const)("takes three times %i for a stop", async (status, reason) => {
    const { orgId, ids } = await setup()
    broken = { status }
    for (const issueId of ids.slice(0, 2)) {
      expect(await reviewIssue(test.db, { issueId })).toMatchObject({
        ok: false,
        message: MODEL.trouble[reason],
      })
    }
    expect(await modelStop(test.db)).toBeNull()
    expect(fakes.mail).toHaveLength(0)
    // A call that works starts the count again.
    broken = null
    await reviewIssue(test.db, { issueId: ids[0]! })
    broken = { status }

    const run = await review(orgId, "manual")
    expect(run).toMatchObject({ cutOff: true })
    expect(await modelStop(test.db)).toMatchObject({ reason, status })
    expect(fakes.mail).toHaveLength(2)

    broken = null
    await reviewIssue(test.db, { issueId: ids[0]! })
    expect(await modelStop(test.db)).toBeNull()
  })

  it("mails once a day at most, whatever the reason, until it works", async () => {
    await setup()
    const fails = (status: number, at: Date) =>
      modelFailed(test.db, modelError(apiError(status)), "a-model", at)
    const start = Date.now()
    const at = (hours: number) => new Date(start + hours * 60 * MINUTE)
    await fails(401, at(0))
    expect(fakes.mail).toHaveLength(2)
    await fails(402, at(1))
    await fails(401, at(2))
    await fails(402, at(3))
    expect(await modelStop(test.db)).toMatchObject({ reason: "budget" })
    expect(fakes.mail).toHaveLength(2)
    // It lasts: the reason it has now, once.
    await fails(402, at(25))
    await fails(402, at(26))
    await fails(402, at(60))
    expect(fakes.mail).toHaveLength(4)
    expect(fakes.mail[2]!.paragraphs).toContain(MODEL.trouble.budget)
    // It worked: other trouble is news.
    await modelWorked(test.db)
    await fails(401, at(61))
    expect(fakes.mail).toHaveLength(6)
  })

  it("asks once an hour without budget, then reviews what waited", async () => {
    const { orgId, ids } = await setup(4, {
      reviewFrequency: "manual",
      reviewOnArrival: true,
    })
    broken = { status: 402 }
    await review(orgId, "schedule")
    expect(asked).toBe(1)

    const start = Date.now()
    const at = (minutes: number) => new Date(start + minutes * MINUTE)
    // Neither the reviewer nor a scheduled run sends anything.
    expect(await pass(at(20))).toBe("idle")
    await review(orgId, "schedule")
    expect(await lookAtModel(test.db, at(30))).toBe("waits")
    expect(await modelPaused(test.db, at(30))).toBe(true)
    expect(asked).toBe(1)
    const progress = await reviewProgress(test.db, orgId, at(30), ids)
    const issue = await test.db.issue.findUniqueOrThrow({
      where: { id: ids[0] },
    })
    expect(progress(issue)).toEqual({
      state: "scheduled",
      at: (await modelStop(test.db))!.nextLookAt.toISOString(),
    })

    expect(await lookAtModel(test.db, at(61))).toBe("still stopped")
    expect(await lookAtModel(test.db, at(62))).toBe("waits")
    expect(asked).toBe(2)
    expect(await unreviewed()).toBe(4)
    expect(fakes.mail).toHaveLength(2)

    broken = null
    expect(await lookAtModel(test.db, at(122))).toBe("works again")
    expect(await modelStop(test.db)).toBeNull()
    expect(await modelPaused(test.db, at(122))).toBe(false)
    expect(await pass(at(123))).toBe("1 started")
    expect(await unreviewed()).toBe(0)
    expect(await pass(at(124))).toBe("idle")
  })

  it("goes on with a run cut short where nothing else would", async () => {
    const { orgId } = await setup(4)
    broken = { status: 402 }
    await review(orgId, "manual")
    broken = null
    expect(await pass(new Date(Date.now() + 30 * MINUTE))).toBe("idle")
    await lookAtModel(test.db, new Date(Date.now() + 61 * MINUTE))
    expect(await pass(new Date(Date.now() + 62 * MINUTE))).toBe("1 started")
    expect(await unreviewed()).toBe(0)
  })

  it("lets a person try at once", async () => {
    const { orgId } = await setup(2)
    broken = { status: 402 }
    await review(orgId, "manual")
    broken = null
    await review(orgId, "manual")
    expect(await unreviewed()).toBe(0)
    expect(await modelStop(test.db)).toBeNull()
  })

  it("counts what was used by purpose, and not what was refused", async () => {
    const { orgId, ctx } = await setup(3)
    broken = { status: 402 }
    await review(orgId, "manual")
    expect(await executeAction(getModelUsage, ctx, {})).toMatchObject({
      usage: [],
      stopped: { reason: "budget" },
    })
    broken = null
    await lookAtModel(test.db, new Date(Date.now() + 61 * MINUTE))
    await review(orgId, "manual")
    expect(await executeAction(getModelUsage, ctx, {})).toMatchObject({
      month: new Date().toISOString().slice(0, 7),
      stopped: null,
      usage: [
        { purpose: "review", calls: 3, inputTokens: 300, outputTokens: 21 },
        { purpose: "check", calls: 1, inputTokens: 100, outputTokens: 7 },
      ],
    })
  })
})
