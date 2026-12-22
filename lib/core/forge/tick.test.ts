import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import type { ForgeIssue } from "@/lib/core/contracts/forge"
import { createTestDb, type TestDb } from "@/test/db"
import { fakeForge, resetOverrides, useFakes } from "@/test/fakes"
import {
  makeApp,
  makeIssue,
  makeRepo,
  makeReport,
  makeReporter,
} from "@/test/factories"

import { forgeFor } from "./index"
import { commentForWatcher, syncIssueToForge } from "./outlet"
import { tick } from "./tick"

const forgeIssue = (number: number, extra: Partial<ForgeIssue> = {}) => ({
  number,
  title: "Crash",
  body: "On start",
  state: "open" as const,
  url: `https://forge.example/i/${number}`,
  author: "sam",
  isBot: false,
  labels: [],
  createdAt: new Date(),
  updatedAt: new Date(),
  ...extra,
})

describe("the forge outlet and tick", () => {
  let test: TestDb
  let forge: ReturnType<typeof fakeForge>
  beforeAll(async () => {
    test = await createTestDb()
  })
  afterAll(() => test.close())
  beforeEach(async () => {
    forge = useFakes().forge
    await test.db.organization.deleteMany()
  })
  afterEach(resetOverrides)

  const writes = () => forge.calls.filter((c) => c.method !== "listIssues")

  async function linked(app: object = {}) {
    const row = await makeApp(test.db, app)
    const repo = await makeRepo(test.db, { appId: row.id })
    return { app: row, repo }
  }

  it("does nothing for an app without a forge", async () => {
    const app = await makeApp(test.db, { pushIssuesToForge: true })
    const issue = await makeIssue(test.db, {
      appId: app.id,
      status: "open",
      lastReviewedAt: new Date(),
    })
    expect(await syncIssueToForge(test.db, issue.id)).toEqual({
      ok: true,
      url: null,
    })
    expect(await tick(test.db, new Date())).toBe("idle")
    expect(forge.calls).toEqual([])
    expect(await forgeFor(test.db, "nope")).toMatchObject({ ok: false })
  })

  it("creates the forge issue once, without report text or addresses", async () => {
    const { app, repo } = await linked()
    const issue = await makeIssue(test.db, {
      appId: app.id,
      title: "Login fails for @all",
      publicSummary: "Mail jo@example.org bounces",
      reportCount: 3,
    })
    await makeReport(test.db, { issueId: issue.id, text: "SECRET WORDS" })
    const [first, second] = await Promise.all([
      syncIssueToForge(test.db, issue.id),
      syncIssueToForge(test.db, issue.id),
    ])
    expect(first).toEqual(second)
    const created = forge.calls.filter((c) => c.method === "createIssue")
    expect(created).toHaveLength(1)
    const sent = JSON.stringify(created[0]?.args)
    expect(sent).not.toContain("SECRET WORDS")
    expect(sent).not.toContain("jo@example.org")
    expect(sent).not.toContain("@all")
    expect(sent).toContain(`/issues/${issue.number}`)
    expect(sent).toContain("Reports: 3")
    expect(
      await test.db.issue.findUnique({ where: { id: issue.id } }),
    ).toMatchObject({ forgeRepoId: repo.id, forgeNumber: 1 })
  })

  it("comments on the watcher's own forge issue", async () => {
    const { app, repo } = await linked()
    const issue = await makeIssue(test.db, {
      appId: app.id,
      forgeRepoId: repo.id,
      forgeNumber: 1,
    })
    const reporter = await makeReporter(test.db, { appId: app.id })
    await makeReport(test.db, {
      issueId: issue.id,
      reporterId: reporter.id,
      channel: "forge",
      repoId: repo.id,
      forgeRef: "issue:5",
    })
    await commentForWatcher(test.db, {
      issueId: issue.id,
      reporterId: reporter.id,
      body: "Fixed",
    })
    expect(forge.comments).toEqual([
      { repo: repo.fullName, number: 5, body: "Fixed" },
    ])
  })

  it("pushes reviewed issues of apps that want them", async () => {
    const { app } = await linked({ pushIssuesToForge: true })
    await makeIssue(test.db, { appId: app.id, status: "new" })
    await makeIssue(test.db, {
      appId: app.id,
      status: "open",
      lastReviewedAt: new Date(),
    })
    await tick(test.db, new Date())
    await tick(test.db, new Date())
    expect(forge.calls.filter((c) => c.method === "createIssue")).toHaveLength(
      1,
    )
  })

  it("closes the forge copy of a closed issue, once", async () => {
    const { app, repo } = await linked()
    await makeIssue(test.db, {
      appId: app.id,
      status: "closed",
      closedAt: new Date(),
      forgeRepoId: repo.id,
      forgeNumber: 4,
    })
    await tick(test.db, new Date())
    await tick(test.db, new Date())
    expect(writes().map((c) => c.method)).toEqual(["closeIssue"])
  })

  it("polls for issues the webhook did not bring", async () => {
    const { repo } = await linked()
    const later = () => new Date(Date.now() + 60 * 60_000)
    forge.issues.set(repo.fullName, [
      forgeIssue(1, { updatedAt: later() }),
      forgeIssue(2, { updatedAt: later(), isBot: true }),
    ])
    await tick(test.db, new Date())
    expect(await test.db.issue.count({ where: { forgeRepoId: repo.id } })).toBe(
      1,
    )
    // Not due again yet.
    forge.calls.length = 0
    await tick(test.db, new Date())
    expect(forge.calls).toEqual([])
    // Closed there, then reopened there, seen by the poll alone.
    const [first] = forge.issues.get(repo.fullName)!
    const state = () =>
      test.db.issue.findFirstOrThrow({ where: { forgeRepoId: repo.id } })
    first!.state = "closed"
    first!.updatedAt = new Date(Date.now() + 5 * 60 * 60_000)
    await tick(test.db, later())
    expect(await state()).toMatchObject({ status: "closed" })
    first!.state = "open"
    await tick(test.db, new Date(Date.now() + 2 * 60 * 60_000))
    expect(await state()).toMatchObject({ status: "open" })
  })

  it("records why a repository cannot be read", async () => {
    const { repo } = await linked()
    forge.listIssues = async () => ({
      ok: false,
      code: "RATE_LIMITED",
      message: "Slow down.",
    })
    await tick(test.db, new Date())
    expect(
      await test.db.repo.findUnique({ where: { id: repo.id } }),
    ).toMatchObject({ syncState: "error", syncError: "Slow down." })
  })
})
