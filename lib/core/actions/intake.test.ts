import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import { executeAction } from "@/lib/core/contracts/action"
import { makeAdmin, makeApp, makeOrg } from "@/test/factories"
import { createTestDb, type TestDb } from "@/test/db"
import { resetOverrides, useFakes } from "@/test/fakes"

import {
  blockReporter,
  clearReporterFlag,
  getIntakeStats,
  getReporter,
  listReporters,
  sendTestReport,
  unblockReporter,
} from "./intake"

let test: TestDb

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(() => {
  useFakes()
})
afterEach(resetOverrides)

async function context() {
  const org = await makeOrg(test.db)
  const admin = await makeAdmin(test.db)
  return { db: test.db, admin, orgId: org.id, now: new Date() }
}

describe("intake actions", () => {
  it("sends a test report through intake", async () => {
    const ctx = await context()
    const app = await makeApp(test.db, {
      orgId: ctx.orgId,
      webhookUrl: "https://app.example/hook",
    })
    const send = (reporter: string) =>
      executeAction(sendTestReport, ctx, {
        app: app.slug,
        text: "Streak resets",
        reporter,
      })
    expect(await send("test-user-1")).toMatchObject({
      ok: true,
      issue: 1,
      outcome: "new",
      embedded: true,
      trust: "unverified_email",
      webhook: "no_watcher",
    })
    expect(await send("test user 2")).toMatchObject({
      outcome: "merged",
      webhook: "queued",
    })
    expect(await executeAction(getIntakeStats, ctx, {})).toMatchObject({
      total: 2,
      byChannel: { api: 2, forge: 0, portal: 0 },
    })
  })

  it("respects an app that takes only verified addresses", async () => {
    const ctx = await context()
    const app = await makeApp(test.db, {
      orgId: ctx.orgId,
      acceptedTrust: ["verified_email"],
    })
    expect(
      await executeAction(sendTestReport, ctx, { app: app.id, text: "Hi" }),
    ).toMatchObject({ ok: true, trust: "verified_email", webhook: "not_set" })
  })

  it("lists, blocks and unflags reporters of this organization only", async () => {
    const ctx = await context()
    const app = await makeApp(test.db, { orgId: ctx.orgId })
    await executeAction(sendTestReport, ctx, { app: app.slug, text: "Hi" })
    const list = await executeAction(listReporters, ctx, {})
    if (!list.ok) throw new Error(list.message)
    expect(list.total).toBe(1)
    const { id } = list.reporters[0]!

    expect(await executeAction(blockReporter, ctx, { id })).toMatchObject({
      reporter: { blocked: true },
    })
    expect(
      await executeAction(listReporters, ctx, { show: "blocked" }),
    ).toMatchObject({ total: 1 })
    expect(await executeAction(unblockReporter, ctx, { id })).toMatchObject({
      reporter: { blocked: false },
    })
    await test.db.reporter.update({
      where: { id },
      data: { flaggedAt: new Date(), flagReason: "flood" },
    })
    expect(await executeAction(clearReporterFlag, ctx, { id })).toMatchObject({
      reporter: { flagged: false },
    })
    const detail = await executeAction(getReporter, ctx, { id })
    expect(detail).toMatchObject({ recent: [{ issue: 1, kind: "report" }] })

    const elsewhere = await context()
    expect(await executeAction(blockReporter, elsewhere, { id })).toMatchObject(
      { code: "NOT_FOUND" },
    )
  })
})
