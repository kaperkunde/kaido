import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import { reviewQueue } from "@/lib/core/issues/overview"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeApp,
  makeFixRun,
  makeIssue,
  makeReport,
  makeReporter,
  makeRepo,
} from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { applyDecision, approveReview } from "./execute"
import { fixRunSettled } from "./hooks"

const by = { userId: "user_x", name: "Kim" }

describe("a person's verdict", () => {
  let test: TestDb
  beforeAll(async () => {
    test = await createTestDb()
  })
  afterAll(() => test.close())
  beforeEach(() => {
    useFakes()
  })
  afterEach(resetOverrides)

  async function waiting(kind: "fix" | "ask" = "fix") {
    const app = await makeApp(test.db)
    const repo = await makeRepo(test.db, { appId: app.id })
    const issue = await makeIssue(test.db, { appId: app.id })
    const reporter = await makeReporter(test.db, {
      appId: app.id,
      trust: "verified_email",
      email: "w@example.org",
    })
    await makeReport(test.db, { issueId: issue.id, reporterId: reporter.id })
    await test.db.watcher.create({
      data: { issueId: issue.id, reporterId: reporter.id, channel: "email" },
    })
    const applied = await applyDecision(test.db, {
      issueId: issue.id,
      source: "ai",
      decision: {
        kind: "human_review",
        recommended:
          kind === "fix"
            ? { kind: "fix", repoId: repo.id }
            : { kind: "ask", question: "Which phone?" },
        reasoning: "Your rule.",
      },
    })
    if (!applied.ok) throw new Error(applied.message)
    return { app, repo, issue, suggestion: applied.verdict }
  }

  const state = (id: string) =>
    test.db.issue.findUniqueOrThrow({
      where: { id },
      include: {
        verdicts: { orderBy: { createdAt: "asc" } },
        notifications: true,
        fixRuns: true,
      },
    })

  async function idOf(issueId: string) {
    const issue = await test.db.issue.findUniqueOrThrow({
      where: { id: issueId },
    })
    const queue = await reviewQueue(test.db, issue.orgId, 1000)
    return queue.items.find((row) => row.number === issue.number)!
      .recommendation!
  }

  it("is asked for before a confidential issue goes into an open one", async () => {
    const app = await makeApp(test.db)
    const make = (confidential: boolean) =>
      makeIssue(test.db, { appId: app.id, confidential })
    const open = await make(false)
    const close = async (id: string, duplicateOf: number) => {
      const applied = await applyDecision(test.db, {
        issueId: id,
        source: "ai",
        decision: { kind: "duplicate", duplicateOf, reasoning: "The same." },
      })
      if (!applied.ok) throw new Error(applied.message)
      return state(id)
    }

    const kept = await make(true)
    expect(await close(kept.id, open.number)).toMatchObject({
      status: "waiting_review",
      duplicateOfId: null,
    })
    await approveReview(test.db, { issueId: kept.id, by })
    expect(await state(kept.id)).toMatchObject({
      status: "closed",
      duplicateOfId: open.id,
    })

    // Into another that stays with the team it goes by itself.
    const other = await make(true)
    expect(await close((await make(true)).id, other.number)).toMatchObject({
      status: "closed",
      duplicateOfId: other.id,
    })
  })

  it("does nothing when a second person acted on what had changed", async () => {
    const { issue } = await waiting()
    const seen = await idOf(issue.id)
    // Another person, or the nightly review, suggests something else.
    await applyDecision(
      test.db,
      {
        issueId: issue.id,
        source: "ai",
        decision: {
          kind: "human_review",
          recommended: { kind: "ask", question: "Which OS?" },
          reasoning: "A new report came in.",
        },
      },
      { replaceAwaiting: true },
    )
    const stale = await approveReview(test.db, { issueId: issue.id, by, seen })
    const current = await idOf(issue.id)
    expect(current).not.toBe(seen)
    expect(stale).toEqual({
      ok: true,
      already: false,
      changed: { recommendation: current },
    })
    const after = await state(issue.id)
    expect(after.status).toBe("waiting_review")
    expect(after.fixRuns).toEqual([])

    const fresh = { issueId: issue.id, by, seen: current }
    expect(await approveReview(test.db, fresh)).toEqual({
      ok: true,
      already: false,
    })
    // The same click again, and another person's older screen.
    expect(await approveReview(test.db, fresh)).toEqual({
      ok: true,
      already: true,
    })
    expect(
      await approveReview(test.db, { issueId: issue.id, by, seen }),
    ).toEqual({ ok: true, already: false, changed: { recommendation: null } })
  })

  it("does nothing when the fix would now land elsewhere", async () => {
    const { issue, repo } = await waiting()
    const seen = await idOf(issue.id)
    await test.db.repo.update({
      where: { id: repo.id },
      data: { strategy: "merge_dev", targetBranch: "dev" },
    })
    const result = await approveReview(test.db, { issueId: issue.id, by, seen })
    expect(result).toMatchObject({ ok: true, changed: {} })
    expect((await state(issue.id)).fixRuns).toEqual([])
  })

  it("approves once, however often it is clicked", async () => {
    const { issue } = await waiting()
    const both = await Promise.all([
      approveReview(test.db, { issueId: issue.id, by }),
      approveReview(test.db, { issueId: issue.id, by }),
    ])
    expect(both).toEqual([
      { ok: true, already: false },
      { ok: true, already: true },
    ])
    const after = await state(issue.id)
    expect(after.status).toBe("fix_running")
    expect(after.fixRuns).toHaveLength(1)
    expect(after.verdicts.map((v) => [v.source, v.kind, v.state])).toEqual([
      ["ai", "human_review", "approved"],
      ["human", "fix", "executed"],
    ])
  })

  it("replaces the suggestion with another choice, once", async () => {
    const { issue } = await waiting()
    const input = {
      issueId: issue.id,
      source: "human" as const,
      by,
      decision: { kind: "ask" as const, question: "Which OS?", reasoning: "" },
    }
    await applyDecision(test.db, input)
    await applyDecision(test.db, input)
    const after = await state(issue.id)
    expect(after.status).toBe("waiting_reporter")
    expect(after.verdicts.map((v) => v.state)).toEqual(["replaced", "executed"])
    expect(after.notifications).toHaveLength(1)
    expect(after.fixRuns).toEqual([])
  })

  it("refuses a repository of another app", async () => {
    const { issue } = await waiting("ask")
    const other = await makeRepo(test.db)
    const result = await applyDecision(test.db, {
      issueId: issue.id,
      source: "human",
      by,
      decision: { kind: "fix", repoId: other.id, reasoning: "" },
    })
    expect(result).toMatchObject({ ok: false, code: "INVALID" })
    expect((await state(issue.id)).status).toBe("waiting_review")
  })

  it("does not let the reviewer overrule a waiting issue", async () => {
    const { issue } = await waiting("ask")
    const result = await applyDecision(test.db, {
      issueId: issue.id,
      source: "ai",
      decision: { kind: "hold", reasoning: "" },
    })
    expect(result).toMatchObject({ ok: false, code: "CONFLICT" })
  })

  it("counts spam once per reporter", async () => {
    const { issue } = await waiting("ask")
    const reporter = await test.db.report.findFirstOrThrow({
      where: { issueId: issue.id },
    })
    await makeReport(test.db, {
      issueId: issue.id,
      reporterId: reporter.reporterId,
    })
    await applyDecision(test.db, {
      issueId: issue.id,
      source: "human",
      by,
      decision: { kind: "close", reason: "spam", reasoning: "" },
    })
    const row = await test.db.reporter.findUniqueOrThrow({
      where: { id: reporter.reporterId },
    })
    expect(row.spamCount).toBe(1)
  })

  it.each([
    ["merged", "closed", ["fixed"]],
    ["failed", "waiting_review", []],
    ["pr_for_human", "fix_running", []],
  ] as const)("settles a %s fix run", async (ended, status, told) => {
    const { issue, repo } = await waiting()
    await test.db.issue.update({
      where: { id: issue.id },
      data: { status: "fix_running" },
    })
    const run = await makeFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
      state: ended,
    })
    await fixRunSettled(test.db, run.id)
    await fixRunSettled(test.db, run.id)
    const after = await state(issue.id)
    expect(after.status).toBe(status)
    expect(after.notifications.map((row) => row.kind)).toEqual(told)
    expect(
      await test.db.activityEntry.count({ where: { fixRunId: run.id } }),
    ).toBe(1)
  })
})
