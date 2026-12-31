import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { moveToRepository } from "@/lib/core/actions/chat"
import { registry } from "@/lib/core/actions/registry"
import { cardOfIssue } from "@/lib/core/cards/read"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import { tick } from "@/lib/core/fix/tick"
import { RESUME } from "@/lib/strings/fix"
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

import { moveChoices } from "./move"

/** Work that belongs in another repository, of its own app or of another. */

describe("moving an issue to another repository", () => {
  let test: TestDb
  let fakes: ReturnType<typeof useFakes>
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
    fakes = useFakes()
    await test.db.organization.deleteMany()
    await test.pg.exec("DELETE FROM queue.jobs")
  })

  /** `own` and `far`: whether each repository is private. */
  async function setUp({
    own: ownPrivate = null,
    far: farPrivate = null,
  }: { own?: boolean | null; far?: boolean | null } = {}) {
    const shop = await makeApp(test.db, { name: "Shop" })
    const kit = await makeApp(test.db, { name: "Kit", orgId: shop.orgId })
    const own = await makeRepo(test.db, {
      appId: shop.id,
      private: ownPrivate,
    })
    const far = await makeRepo(test.db, {
      appId: kit.id,
      private: farPrivate,
      strategy: "merge_dev",
      targetBranch: "dev",
    })
    const issue = await makeIssue(test.db, {
      appId: shop.id,
      status: "waiting_review",
      title: "The button is grey",
      publicSummary: "The button is grey.",
    })
    const move = (repoId: string, more: object = {}) =>
      executeAction(
        moveToRepository,
        { db: test.db, admin, orgId: shop.orgId, now: new Date() },
        { number: issue.number, repoId, ...more },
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
        // Moving it is no word about a merge.
        strategy: "pr",
        issue: { id: at.issue.id, appId: at.kit.id, status: "fix_running" },
      },
    ])
  })

  it("asks before the work leaves a private repository", async () => {
    const at = await setUp({ own: true, far: false })
    await makeReport(test.db, {
      issueId: at.issue.id,
      channel: "forge",
      repoId: at.own.id,
      text: "The clinic in the north sees it.",
    })
    await test.db.verdict.create({
      data: {
        issueId: at.issue.id,
        source: "ai",
        kind: "human_review",
        state: "awaiting_review",
        recommended: { kind: "fix", repoId: at.far.id },
        ask: {
          summary: "The button is grey.",
          question: "Fix this?",
          recommended: { action: "fix" },
          options: [],
        },
      },
    })
    const card = await cardOfIssue(
      test.db,
      at.shop.orgId,
      at.issue.number,
      new Date(),
    )
    expect(card!.answers[0]).toMatchObject({
      act: { do: "move", repoId: at.far.id, acceptPublic: true },
      confirm: { text: expect.stringContaining("may be public") },
    })
    const approve = () =>
      executeAction(
        registry.find(({ name }) => name === "approve_review")!,
        { db: test.db, admin, orgId: at.shop.orgId, now: new Date() },
        { number: at.issue.number },
      )
    for (const refused of [await at.move(at.far.id), await approve()]) {
      expect(refused).toMatchObject({
        ok: false,
        code: "CONFLICT",
        message: expect.stringContaining("may be public"),
      })
    }
    expect(await at.runs()).toEqual([])

    expect(await at.move(at.far.id, { acceptPublic: true })).toMatchObject({
      ok: true,
    })
    await tick(test.db, new Date())
    const [session] = [...fakes.fixer.sessions.values()]
    expect(session!.run.task).toContain("was written in private")
  })

  it.each([
    ["to a private repository", { own: true, far: true }],
    ["from a public one", { own: false, far: false }],
  ])("asks nothing %s", async (_, privacy) => {
    const at = await setUp(privacy)
    await makeReport(test.db, {
      issueId: at.issue.id,
      channel: "forge",
      repoId: at.own.id,
    })
    expect(await at.move(at.far.id)).toMatchObject({ ok: true })
    await tick(test.db, new Date())
    const [session] = [...fakes.fixer.sessions.values()]
    expect(session!.run.task).not.toContain("was written in private")
  })

  it("leaves what the app's own users sent, and has it wait", async () => {
    const at = await setUp()
    await makeReport(test.db, { issueId: at.issue.id, text: "Private words" })
    const moved = await at.move(at.far.id)
    expect(moved).toMatchObject({ ok: true, copied: true, app: "Kit" })
    const [run] = await at.runs()
    expect(run).toMatchObject({
      repoId: at.far.id,
      strategy: "pr",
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

  it("keeps reports and replaces a paused session within the app", async () => {
    const at = await setUp()
    await makeReport(test.db, { issueId: at.issue.id })
    const next = await makeRepo(test.db, { appId: at.shop.id })
    expect(await at.move(at.own.id)).toMatchObject({ ok: true, copied: false })
    await tick(test.db, new Date())
    const [before] = await at.runs()
    const session = fakes.fixer.sessions.get(before!.sessionId!)
    expect(session).toBeDefined()
    await test.db.fixRun.update({
      where: { id: before!.id },
      data: { state: "paused", abandonReason: "needs_person" },
    })
    expect(await at.move(next.id)).toMatchObject({
      ok: true,
      number: at.issue.number,
      copied: false,
    })
    expect(session).toMatchObject({ stopped: true, archived: true })
    expect(await at.runs()).toMatchObject([
      { state: "cancelled", outcome: RESUME.moved },
      { issueId: at.issue.id, repoId: next.id, state: "queued" },
    ])
    expect(
      await test.db.report.count({ where: { issueId: at.issue.id } }),
    ).toBe(1)
  })

  it("lists disabled destinations but refuses them before stopping work", async () => {
    const at = await setUp()
    const off = await makeRepo(test.db, {
      appId: at.shop.id,
      fixingEnabled: false,
    })
    const stranger = await makeRepo(test.db)
    expect(await moveChoices(test.db, at.issue)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: off.id, fixingEnabled: false }),
        expect.objectContaining({ id: at.own.id, app: "Shop" }),
        expect.objectContaining({ id: at.far.id, app: "Kit" }),
      ]),
    )
    await makeFixRun(test.db, {
      issueId: at.issue.id,
      repoId: at.own.id,
      state: "paused",
    })
    expect(await at.move(off.id)).toMatchObject({
      ok: false,
      message: expect.stringContaining("Fixing is off"),
    })
    expect(await at.move(stranger.id)).toMatchObject({
      ok: false,
      code: "INVALID",
    })
    expect(await at.runs()).toMatchObject([{ state: "paused" }])
  })

  it("ends a session that waits when the issue goes to another app", async () => {
    const at = await setUp()
    const before = await makeFixRun(test.db, {
      issueId: at.issue.id,
      repoId: at.own.id,
      state: "paused",
      abandonReason: "needs_person",
    })
    expect(await at.move(at.far.id)).toMatchObject({ ok: true, copied: false })
    expect(await at.runs()).toMatchObject([
      { id: before.id, state: "cancelled", outcome: RESUME.moved },
      { repoId: at.far.id, state: "queued", issue: { appId: at.kit.id } },
    ])
  })

  it("does not take along what the fix elsewhere was to read", async () => {
    const at = await setUp()
    const next = await makeRepo(test.db, { appId: at.shop.id })
    await test.db.verdict.create({
      data: {
        issueId: at.issue.id,
        source: "ai",
        kind: "human_review",
        state: "awaiting_review",
        recommended: { kind: "fix", repoId: at.own.id },
        reads: [{ repo: next.fullName, why: "It holds the button." }],
      },
    })
    expect(await at.move(next.id)).toMatchObject({ ok: true, copied: false })
    expect(
      await test.db.verdict.findFirst({
        where: { issueId: at.issue.id, state: "executed" },
      }),
    ).toMatchObject({ repoId: next.id, reads: null })
  })

  it("warns within the app too, before private work may become public", async () => {
    const at = await setUp({ own: true })
    const open = await makeRepo(test.db, {
      appId: at.shop.id,
      private: false,
    })
    expect(await at.move(open.id)).toMatchObject({
      ok: false,
      field: "acceptPublic",
    })
    expect(await at.move(open.id, { acceptPublic: true })).toMatchObject({
      ok: true,
    })
  })

  it("keeps a waiting session that has a pull request", async () => {
    const at = await setUp()
    await makeFixRun(test.db, {
      issueId: at.issue.id,
      repoId: at.own.id,
      state: "paused",
      prNumber: 40,
    })
    expect(await at.move(at.far.id)).toMatchObject({ code: "CONFLICT" })
    expect(await at.runs()).toMatchObject([{ state: "paused" }])
  })

  it("offers nothing where the app's only repository is all there is", async () => {
    const app = await makeApp(test.db)
    await makeRepo(test.db, { appId: app.id })
    const issue = await makeIssue(test.db, { appId: app.id })
    expect(await moveChoices(test.db, issue)).toEqual([])
  })
})
