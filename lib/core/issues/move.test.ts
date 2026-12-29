import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { moveToRepository } from "@/lib/core/actions/chat"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeFixRun,
  makeIssue,
  makeRepo,
  makeReport,
  makeReporter,
} from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

/** Work that belongs in a repository of another app. */

describe("moving an issue to another repository", () => {
  let test: TestDb
  let admin: ActionCtx["admin"]

  beforeAll(async () => {
    test = await createTestDb()
    admin = await makeAdmin(test.db)
  })
  afterAll(async () => {
    resetOverrides()
    await test.close()
  })
  beforeEach(async () => {
    useFakes()
    await test.db.organization.deleteMany()
  })

  async function setUp() {
    const shop = await makeApp(test.db, { name: "Shop" })
    const kit = await makeApp(test.db, { name: "Kit", orgId: shop.orgId })
    const own = await makeRepo(test.db, { appId: shop.id })
    const far = await makeRepo(test.db, { appId: kit.id })
    const issue = await makeIssue(test.db, {
      appId: shop.id,
      status: "waiting_review",
      title: "The button is grey",
      publicSummary: "The button is grey.",
    })
    const move = (repoId: string) =>
      executeAction(
        moveToRepository,
        { db: test.db, admin, orgId: shop.orgId, now: new Date() },
        { number: issue.number, repoId },
      )
    const runs = () =>
      test.db.fixRun.findMany({
        orderBy: { number: "asc" },
        include: { issue: true, repo: true },
      })
    return { shop, kit, own, far, issue, move, runs }
  }

  it("takes the issue there and starts the fix, once", async () => {
    const at = await setUp()
    await makeReport(test.db, {
      issueId: at.issue.id,
      channel: "admin",
      reporterId: (
        await makeReporter(test.db, {
          appId: at.shop.id,
          externalId: `admin:${admin.id}`,
        })
      ).id,
    })
    // A fix here that is at work ends.
    const before = await makeFixRun(test.db, {
      issueId: at.issue.id,
      repoId: at.own.id,
      state: "session_running",
    })
    await test.db.issue.update({
      where: { id: at.issue.id },
      data: { status: "fix_running", fixerSince: new Date() },
    })
    expect(await at.move(at.far.id)).toMatchObject({
      ok: true,
      number: at.issue.number,
      app: "Kit",
      copied: false,
    })
    expect(await at.move(at.far.id)).toMatchObject({ already: true })
    expect(await at.runs()).toMatchObject([
      { id: before.id, state: "cancelled" },
      {
        repoId: at.far.id,
        issue: { id: at.issue.id, appId: at.kit.id, status: "fix_running" },
      },
    ])
  })

  it("leaves what the app's own users sent, and has it wait", async () => {
    const at = await setUp()
    await makeReport(test.db, { issueId: at.issue.id, text: "Private words" })
    const moved = await at.move(at.far.id)
    expect(moved).toMatchObject({ ok: true, copied: true, app: "Kit" })
    const [run] = await at.runs()
    expect(run).toMatchObject({
      repoId: at.far.id,
      issue: { appId: at.kit.id },
    })
    const reports = await test.db.report.findMany({
      where: { issueId: run!.issueId },
    })
    expect(JSON.stringify(reports)).not.toContain("Private words")
    expect(
      await test.db.verdict.findFirst({
        where: { issueId: at.issue.id, waitsForId: run!.issueId },
      }),
    ).not.toBeNull()
  })

  it("does not leave a pull request behind", async () => {
    const at = await setUp()
    await makeFixRun(test.db, {
      issueId: at.issue.id,
      repoId: at.own.id,
      state: "pr_for_human",
      prNumber: 40,
    })
    expect(await at.move(at.far.id)).toMatchObject({ code: "CONFLICT" })
    expect(await at.runs()).toMatchObject([{ state: "pr_for_human" }])
  })

  it("refuses the app's own repository, and one of another organization", async () => {
    const at = await setUp()
    const stranger = await makeRepo(test.db)
    for (const id of [at.own.id, stranger.id]) {
      expect(await at.move(id)).toMatchObject({ ok: false, code: "INVALID" })
    }
    expect(await at.runs()).toEqual([])
  })
})
