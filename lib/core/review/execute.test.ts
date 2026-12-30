import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import { reopenIssue } from "@/lib/core/issues/manage"
import { reviewQueue } from "@/lib/core/issues/overview"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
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
import { issuesToReview } from "./select"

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

  describe("on a duplicate of a closed issue", () => {
    async function pair(older: object = {}, newer: object = {}) {
      const app = await makeApp(test.db)
      const reporter = await makeReporter(test.db, { appId: app.id })
      const old = await makeIssue(test.db, {
        appId: app.id,
        status: "closed",
        closeReason: "fixed",
        closedAt: new Date(Date.now() - 86_400_000),
        fixerSince: new Date(Date.now() - 2 * 86_400_000),
        lastReviewedAt: new Date(Date.now() - 2 * 86_400_000),
        reportCount: 1,
        ...older,
      })
      await makeReport(test.db, { issueId: old.id, reporterId: reporter.id })
      const issue = await makeIssue(test.db, { appId: app.id, ...newer })
      await makeReport(test.db, {
        issueId: issue.id,
        reporterId: reporter.id,
        text: "It is back in 2.1",
      })
      const decide = (source: "ai" | "human", reopen = true) =>
        applyDecision(test.db, {
          issueId: issue.id,
          source,
          ...(source === "human" ? { by } : {}),
          decision: {
            kind: "duplicate",
            duplicateOf: old.number,
            sameScope: true,
            reopen,
            reasoning: "The same.",
          },
        })
      const texts = async (issueId: string) =>
        (
          await test.db.report.findMany({
            where: { issueId },
            orderBy: { createdAt: "asc" },
          })
        ).map((report) => report.text)
      return { app, old, issue, decide, texts }
    }

    it("opens that one again for triage, with the new report", async () => {
      const { app, old, issue, decide, texts } = await pair()
      expect((await decide("ai")).ok).toBe(true)
      expect(await state(issue.id)).toMatchObject({
        status: "closed",
        closeReason: "duplicate",
        duplicateOfId: old.id,
      })
      expect(await state(old.id)).toMatchObject({
        status: "new",
        closeReason: null,
        closedAt: null,
        fixerSince: null,
        lastReviewedAt: null,
        reportCount: 2,
      })
      expect(await texts(old.id)).toContain("It is back in 2.1")
      expect(await texts(issue.id)).toEqual(["It is back in 2.1"])
      const due = await issuesToReview(test.db, app.orgId, true)
      expect(due.map(({ id }) => id)).toEqual([old.id])
    })

    it("leaves it closed where triage finds it done", async () => {
      const { old, issue, decide, texts } = await pair()
      expect((await decide("ai", false)).ok).toBe(true)
      expect((await state(issue.id)).status).toBe("closed")
      expect((await state(old.id)).status).toBe("closed")
      expect(await texts(old.id)).toHaveLength(1)
    })

    /** The card of the newer issue, which waits for a person. */
    async function asked(id: string) {
      const { status, verdicts } = await state(id)
      expect(status).toBe("waiting_review")
      const card = verdicts.at(-1)!
      expect(card.recommended).toMatchObject({ kind: "duplicate" })
      return card.reasoning
    }

    it.each(["wont_fix", "not_a_bug"] as const)(
      "asks first where a person closed it as %s",
      async (reason) => {
        const { old, issue, decide } = await pair({
          status: "new",
          closeReason: null,
          closedAt: null,
          fixerSince: null,
          title: "Sync stops",
        })
        await applyDecision(test.db, {
          issueId: old.id,
          source: "human",
          by,
          decision: { kind: "close", reason, reasoning: "" },
        })
        await decide("ai")
        const why = await asked(issue.id)
        expect(why).toContain(`#${old.number} was closed as`)
        expect(why).toContain("by a person")
        expect(why).toContain("Sync stops")
        expect((await state(old.id)).status).toBe("closed")
        await approveReview(test.db, { issueId: issue.id, by })
        expect((await state(old.id)).status).toBe("new")
      },
    )

    it.each([
      [true, false],
      [false, true],
      [false, false],
    ])(
      "opens a trusted request by itself only where no fix is asked about (always %s, others %s)",
      async (alwaysReviewFixes, askUntrusted) => {
        const { app, old, issue, decide } = await pair()
        await test.db.app.update({
          where: { id: app.id },
          data: { alwaysReviewFixes },
        })
        await test.db.organization.update({
          where: { id: app.orgId },
          data: { askUntrusted },
        })
        const admin = await makeAdmin(test.db)
        await makeReport(test.db, {
          issueId: old.id,
          channel: "admin",
          adminId: admin.id,
        })
        await decide("ai")
        const asks = alwaysReviewFixes || askUntrusted
        if (asks) expect(await asked(issue.id)).toContain("trusted request")
        expect((await state(old.id)).status).toBe(asks ? "closed" : "new")
      },
    )

    it.each([
      [true, null, "closed"],
      [true, new Date(), "new"],
      [false, null, "new"],
    ] as const)(
      "asks about a trusted request where nobody known reports it now (trusted %s, confirmed %s)",
      async (trusted, confirmedAt, status) => {
        const { app, old, issue, decide } = await pair()
        await test.db.organization.update({
          where: { id: app.orgId },
          data: { askUntrusted: false },
        })
        if (trusted) {
          const admin = await makeAdmin(test.db)
          await makeReport(test.db, {
            issueId: old.id,
            channel: "admin",
            adminId: admin.id,
          })
        }
        await makeReport(test.db, {
          issueId: issue.id,
          channel: "portal",
          keyless: true,
          confirmedAt,
        })
        await decide("ai")
        expect((await state(old.id)).status).toBe(status)
        if (status === "closed") {
          expect(await asked(issue.id)).toContain("trusted request")
          await approveReview(test.db, { issueId: issue.id, by })
          expect((await state(old.id)).status).toBe("new")
        }
      },
    )

    it("opens it by itself for a trusted request, whoever closed it", async () => {
      const { old, issue, decide } = await pair({
        status: "new",
        closeReason: null,
        closedAt: null,
      })
      await applyDecision(test.db, {
        issueId: old.id,
        source: "human",
        by,
        decision: { kind: "close", reason: "wont_fix", reasoning: "" },
      })
      const admin = await makeAdmin(test.db)
      await makeReport(test.db, {
        issueId: issue.id,
        channel: "admin",
        adminId: admin.id,
      })
      await decide("ai")
      expect((await state(issue.id)).status).toBe("closed")
      expect((await state(old.id)).status).toBe("new")
    })

    it("asks first where a stopped run left its pull request", async () => {
      const { old, issue, decide } = await pair()
      const repo = await makeRepo(test.db, { appId: old.appId })
      await makeFixRun(test.db, {
        issueId: old.id,
        repoId: repo.id,
        state: "cancelled",
        prNumber: 7,
      })
      await decide("ai")
      expect(await asked(issue.id)).toContain("its fix was not merged")
      expect((await state(old.id)).status).toBe("closed")
    })

    it("goes on with a pull request that still waits, once a person says so", async () => {
      const { old, issue, decide } = await pair()
      const repo = await makeRepo(test.db, { appId: old.appId })
      await makeFixRun(test.db, {
        issueId: old.id,
        repoId: repo.id,
        state: "pr_for_human",
      })
      expect((await decide("ai")).ok).toBe(true)
      expect(await asked(issue.id)).toContain("its fix was not merged")
      expect((await state(old.id)).status).toBe("closed")
      await approveReview(test.db, { issueId: issue.id, by })
      const after = await state(old.id)
      expect(after.status).toBe("fix_running")
      expect(after.fixerSince).not.toBeNull()
    })

    it("copies nothing confidential into an open one", async () => {
      const { old, issue, decide, texts } = await pair(
        {},
        { confidential: true },
      )
      await decide("ai")
      expect((await state(issue.id)).status).toBe("waiting_review")
      expect((await state(old.id)).status).toBe("closed")
      await approveReview(test.db, { issueId: issue.id, by })
      expect((await state(old.id)).status).toBe("new")
      expect(await texts(old.id)).not.toContain("It is back in 2.1")
    })

    it("does not open an outage", async () => {
      const { old, issue, decide } = await pair({ outage: true })
      expect(await decide("human")).toMatchObject({
        ok: false,
        field: "reopen",
      })
      expect((await state(old.id)).status).toBe("closed")
      expect((await state(issue.id)).status).not.toBe("closed")
    })

    it("copies a report once, however often it is closed into it", async () => {
      const { old, issue, decide, texts } = await pair()
      await decide("human")
      await reopenIssue(test.db, { issueId: issue.id, by, now: new Date() })
      await test.db.issue.update({
        where: { id: old.id },
        data: { status: "closed", closeReason: "fixed" },
      })
      expect((await decide("human")).ok).toBe(true)
      expect(await texts(old.id)).toHaveLength(2)
      expect((await state(old.id)).reportCount).toBe(2)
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
