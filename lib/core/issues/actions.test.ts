import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"

import {
  addTeamNote,
  closeIssue,
  exportIssuesCsv,
  getIssue,
  getOverview,
  getRules,
  listIssues,
  listReviewQueue,
  reopenClosedIssue,
  replyToAll,
  setVerdict,
} from "@/lib/core/actions/review"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeIssue,
  makeOrg,
  makeReport,
  makeReporter,
} from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

describe("the issue actions", () => {
  let test: TestDb
  let ctx: ActionCtx
  let number: number
  beforeAll(async () => {
    useFakes()
    test = await createTestDb()
    const admin = await makeAdmin(test.db)
    const org = await makeOrg(test.db)
    const app = await makeApp(test.db, { orgId: org.id })
    const issue = await makeIssue(test.db, { appId: app.id, reportCount: 1 })
    number = issue.number
    const reporter = await makeReporter(test.db, {
      appId: app.id,
      externalId: "email:person@example.org",
    })
    await makeReport(test.db, {
      issueId: issue.id,
      reporterId: reporter.id,
      text: "=HYPERLINK(1) crashes",
    })
    await test.db.watcher.create({
      data: { issueId: issue.id, reporterId: reporter.id, channel: "forge" },
    })
    ctx = { db: test.db, admin, orgId: org.id, now: new Date() }
  })
  afterEach(() => {
    ctx = { ...ctx, now: new Date() }
  })
  afterAll(async () => {
    resetOverrides()
    await test.close()
  })

  it("lists, filters and searches", async () => {
    const all = await executeAction(listIssues, ctx, {})
    expect(all).toMatchObject({ ok: true, matching: 1, open: 1, total: 1 })
    for (const filter of [
      { search: `#${number}` },
      { search: "CRASHES" },
      { verdict: "none" },
      { channel: "api" },
    ]) {
      expect(await executeAction(listIssues, ctx, filter)).toMatchObject({
        matching: 1,
      })
    }
    for (const filter of [
      { status: "closed" },
      { verdict: "hold" },
      { maybeDuplicate: true },
    ]) {
      expect(await executeAction(listIssues, ctx, filter)).toMatchObject({
        matching: 0,
      })
    }
  })

  it("exports CSV a spreadsheet will not run", async () => {
    const result = await executeAction(exportIssuesCsv, ctx, {})
    if (!result.ok) throw new Error(result.message)
    expect(result.csv).toContain(",'=HYPERLINK(1) crashes,")
  })

  it("notes, replies, closes and reopens", async () => {
    await executeAction(addTeamNote, ctx, { number, text: "Look at this" })
    for (let i = 0; i < 2; i++) {
      expect(
        await executeAction(replyToAll, ctx, { number, text: "On it" }),
      ).toEqual({ ok: true, sentTo: 1 })
    }
    await executeAction(closeIssue, ctx, { number, reason: "wont_fix" })
    await executeAction(reopenClosedIssue, ctx, { number })
    await executeAction(setVerdict, ctx, { number, decision: { kind: "hold" } })
    expect(
      await executeAction(listIssues, ctx, { verdict: "hold" }),
    ).toMatchObject({ matching: 1 })

    const issue = await executeAction(getIssue, ctx, { number })
    if (!issue.ok) throw new Error(issue.message)
    expect(issue.reports[0]?.reporter).toBe("pe…@example.org")
    expect(issue.watchers).toMatchObject({ total: 1, forge: 1 })
    expect(issue.activity.map((entry) => entry.type).sort()).toEqual([
      "note",
      "reply",
      "status",
      "status",
      "status",
    ])
    expect(await test.db.notification.count({ where: { kind: "reply" } })).toBe(
      1,
    )
  })

  it("answers the overview, the queue and the rules", async () => {
    expect(await executeAction(getOverview, ctx, {})).toMatchObject({
      ok: true,
      newIssues: 1,
    })
    expect(await executeAction(listReviewQueue, ctx, {})).toMatchObject({
      total: 0,
    })
    expect(await executeAction(getRules, ctx, { app: "nope" })).toMatchObject({
      code: "NOT_FOUND",
    })
  })
})
