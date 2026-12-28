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

import { createTestDb, type TestDb } from "@/test/db"
import { makeApp, makeIssue, makeOrg, makeReport } from "@/test/factories"
import {
  createFakeLlm,
  resetOverrides,
  useFakes,
  useLlmEnv,
} from "@/test/fakes"

const MINUTE = 60_000

/** Kaido as another process has it: nothing in memory is shared. */
async function otherProcess() {
  vi.resetModules()
  const [run, tick] = await Promise.all([import("./run"), import("./tick")])
  return { ...run, ...tick }
}

describe("a review run and the process at work on it", () => {
  let test: TestDb
  let llm: FakeLlm
  let restore: () => void
  /** What the model waits for before it answers. */
  let hold: Promise<void> | null
  let release: () => void

  beforeAll(async () => {
    useFakes()
    test = await createTestDb()
    llm = await createFakeLlm()
    restore = useLlmEnv(llm.baseURL)
  })
  afterAll(async () => {
    restore()
    resetOverrides()
    await llm.close()
    await test.close()
  })
  beforeEach(async () => {
    await test.db.organization.deleteMany()
    hold = new Promise((resolve) => (release = resolve))
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
    llm.setScript(() => ({
      calls: [
        {
          name: "submit_verdict",
          args: {
            reasoning: "Because.",
            title: "Sync fails",
            publicSummary: "Sync fails.",
            kind: "hold",
          },
        },
      ],
    }))
    // The first question waits, as with a slow model.
    const real = globalThis.fetch
    vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
      const waits = hold
      hold = null
      await waits
      return real(...args)
    })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  async function setup(issues = 2) {
    const { id: orgId } = await makeOrg(test.db, {
      reviewFrequency: "manual",
      reviewOnArrival: true,
    })
    const app = await makeApp(test.db, { orgId })
    const ids: string[] = []
    for (let i = 0; i < issues; i++) {
      const issue = await makeIssue(test.db, { appId: app.id, reportCount: 1 })
      await makeReport(test.db, { issueId: issue.id })
      ids.push(issue.id)
    }
    return { orgId, ids }
  }
  /** A run whose first question the model has not answered yet. */
  async function begin(orgId: string) {
    const kaido = await otherProcess()
    const run = await kaido.startReviewRun(test.db, {
      orgId,
      trigger: "manual",
    })
    if (!run.ok) throw new Error(run.message)
    await vi.waitFor(() => expect(hold).toBeNull())
    return run
  }
  /** Its process said nothing for so long. */
  const silent = (id: string, ms: number) =>
    test.db.reviewRun.update({
      where: { id },
      data: { aliveAt: new Date(Date.now() - ms) },
    })
  const rowOf = (id: string) =>
    test.db.reviewRun.findUniqueOrThrow({ where: { id } })
  const verdicts = () => test.db.verdict.count()

  it("does not hold up new issues or a run by hand after a restart", async () => {
    for (const byHand of [true, false]) {
      const { orgId } = await setup()
      const dead = await test.db.reviewRun.create({
        data: {
          orgId,
          trigger: "schedule",
          startedAt: new Date(Date.now() - 5 * MINUTE),
          aliveAt: new Date(Date.now() - 4 * MINUTE),
          pending: (await test.db.issue.findMany({ where: { orgId } })).map(
            (issue) => issue.id,
          ),
        },
      })
      hold = null
      const kaido = await otherProcess()
      if (byHand) {
        expect(
          await kaido.startReviewRun(test.db, { orgId, trigger: "manual" }),
        ).toMatchObject({ ok: true, queued: 2 })
      } else {
        expect(await kaido.tick(test.db, new Date())).toBe("1 started")
      }
      await kaido.reviewsIdle()
      expect(
        await test.db.issue.count({ where: { orgId, status: "new" } }),
      ).toBe(0)
      expect(await rowOf(dead.id)).toMatchObject({
        error: expect.stringContaining("stopped"),
        finishedAt: expect.any(Date),
      })
    }
  })

  it("lets one issue be reviewed again after a restart", async () => {
    const { orgId, ids } = await setup(1)
    const single = await test.db.reviewRun.create({
      data: {
        orgId,
        trigger: "single",
        pending: ids,
        aliveAt: new Date(Date.now() - MINUTE),
      },
    })
    hold = null
    const kaido = await otherProcess()
    const again = () => kaido.reviewIssue(test.db, { issueId: ids[0]! })
    expect(await again()).toMatchObject({ ok: false, code: "CONFLICT" })
    await silent(single.id, 4 * MINUTE)
    expect((await again()).ok).toBe(true)
  })

  it("is left alone by a process that starts while it goes on", async () => {
    const { orgId } = await setup()
    const run = await begin(orgId)
    // Longer than any run used to count as active.
    await test.db.reviewRun.update({
      where: { id: run.runId },
      data: { startedAt: new Date(Date.now() - 120 * MINUTE) },
    })
    const other = await otherProcess()
    const start = () =>
      other.startReviewRun(test.db, { orgId, trigger: "manual" })
    expect(await start()).toMatchObject({ ok: false, code: "CONFLICT" })

    // It says so while it waits for the model, not only between issues.
    await silent(run.runId, 2.9 * MINUTE)
    const before = (await rowOf(run.runId)).aliveAt!
    vi.advanceTimersByTime(30_000)
    await vi.waitFor(async () =>
      expect((await rowOf(run.runId)).aliveAt! > before).toBe(true),
    )
    expect(await start()).toMatchObject({ ok: false, code: "CONFLICT" })
    expect(await other.tick(test.db, new Date())).toBe("idle")

    release()
    expect(await run.done).toMatchObject({
      error: null,
      issuesReviewed: 2,
    })
    expect(vi.getTimerCount()).toBe(0)
    expect(await verdicts()).toBe(2)
    expect(await start()).toMatchObject({ ok: true })
    await other.reviewsIdle()
  })

  it("stops when it was taken for dead and is not", async () => {
    const { orgId } = await setup(3)
    const run = await begin(orgId)
    await silent(run.runId, 4 * MINUTE)
    const other = await otherProcess()
    const next = await other.startReviewRun(test.db, {
      orgId,
      trigger: "manual",
    })
    if (!next.ok) throw new Error(next.message)
    expect(await next.done).toMatchObject({ issuesReviewed: 3 })

    release()
    expect((await run.done).error).toContain("stopped")
    // Nothing was decided twice.
    expect(await verdicts()).toBe(3)
  })

  it("of a version that did not say so counts by its age", async () => {
    const { orgId } = await setup()
    const old = await test.db.reviewRun.create({
      data: {
        orgId,
        trigger: "manual",
        startedAt: new Date(Date.now() - 50 * MINUTE),
      },
    })
    hold = null
    const kaido = await otherProcess()
    const start = () =>
      kaido.startReviewRun(test.db, { orgId, trigger: "manual" })
    expect(await start()).toMatchObject({ ok: false, code: "CONFLICT" })
    await test.db.reviewRun.update({
      where: { id: old.id },
      data: { startedAt: new Date(Date.now() - 61 * MINUTE) },
    })
    expect((await start()).ok).toBe(true)
    await kaido.reviewsIdle()
    expect((await rowOf(old.id)).finishedAt).not.toBeNull()
  })
})
