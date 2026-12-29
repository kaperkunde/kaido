import type { FakeLlm } from "@kaperkunde/ai/testing"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { registry } from "@/lib/core/actions/registry"
import { cardOfIssue } from "@/lib/core/cards/read"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import { queueFixRun } from "@/lib/core/fix/queue"
import { tick } from "@/lib/core/fix/tick"
import { ingestReport } from "@/lib/core/intake/ingest"
import { issuesToReview } from "@/lib/core/review/select"
import { tick as reviewTick } from "@/lib/core/review/tick"
import { reviewsIdle } from "@/lib/core/review/run"
import { resetEnv } from "@/lib/env"
import type { Db } from "@/lib/db"
import type { FixState } from "@/lib/generated/prisma/enums"
import { ASK, withAsk } from "@/test/ask"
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
import {
  createFakeLlm,
  resetOverrides,
  useFakes,
  useLlmEnv,
} from "@/test/fakes"

/** The rules of who has an issue, through the doors that people use. */

const ASKS = withAsk("KAIDO-ABANDON: needs_person\nWhich limit?")

describe("one owner", () => {
  let test: TestDb
  let llm: FakeLlm
  let restore: () => void
  let fakes: ReturnType<typeof useFakes>
  let admin: ActionCtx["admin"]
  let now: Date
  let read = 0

  beforeAll(async () => {
    test = await createTestDb()
    admin = await makeAdmin(test.db, { name: "Sam" })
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
    resetOverrides()
    fakes = useFakes()
    now = new Date(Date.now() - 60 * 24 * 60 * 60_000)
    read = 0
    llm.setScript(() => {
      read++
      return {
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
      }
    })
    await test.db.organization.deleteMany()
    await test.db.fixerConnection.deleteMany()
    await test.pg.exec("DELETE FROM queue.jobs")
  })

  async function pass(minutes = 1) {
    now = new Date(now.getTime() + minutes * 60_000)
    await tick(test.db, now)
  }

  async function setUp() {
    const app = await makeApp(test.db, { name: "Shop" })
    const repo = await makeRepo(test.db, { appId: app.id })
    return { app, repo, orgId: app.orgId }
  }
  type At = Awaited<ReturnType<typeof setUp>>

  async function reported(at: At, data = {}) {
    const issue = await makeIssue(test.db, {
      appId: at.app.id,
      status: "open",
      title: "Sync fails",
      publicSummary: "Sync fails.",
      createdAt: now,
      updatedAt: now,
      ...data,
    })
    const reporter = await makeReporter(test.db, {
      appId: at.app.id,
      trust: "verified_email",
      email: "someone@example.org",
    })
    await makeReport(test.db, { issueId: issue.id, reporterId: reporter.id })
    return { ...at, issue, reporter }
  }
  type Of = Awaited<ReturnType<typeof reported>>

  const act = async (
    { orgId }: At,
    name: string,
    input: Record<string, unknown>,
  ) => {
    const action = registry.find((one) => one.name === name)!
    return executeAction(action, { db: test.db, admin, orgId, now }, input)
  }
  const decide = (of: Of, decision: object) =>
    act(of, "set_verdict", { number: of.issue.number, decision })
  const on = (of: Of, name: string) =>
    act(of, name, { number: of.issue.number })

  const card = async (of: Of) =>
    (await cardOfIssue(test.db, of.orgId, of.issue.number, now))!
  const said = async (of: Of) => {
    const { state } = await card(of)
    return `${state.state} ${state.reason} ${state.owner}`
  }
  const buttons = async (of: Of) => {
    const { answers, actions } = await card(of)
    const labels = (all: { label: string }[]) =>
      all.map(({ label }) => label).join(", ")
    return `[${labels(answers)}] ${labels(actions)}`
  }
  const runs = (of: Of) =>
    test.db.fixRun.findMany({
      where: { issueId: of.issue.id },
      orderBy: { number: "asc" },
    })

  /** An issue whose fix has begun. */
  async function working() {
    const of = await reported(await setUp())
    expect(await decide(of, { kind: "fix", repoId: of.repo.id })).toMatchObject(
      { ok: true },
    )
    expect(await said(of)).toBe("fixing in_line triage")
    await pass()
    expect(await said(of)).toBe("fixing working fixer")
    return of
  }
  const session = async (of: Of) => {
    const run = (await runs(of)).at(-1)!
    return fakes.fixer.sessions.get(run.sessionId!)!
  }
  async function says(of: Of, text: string) {
    const run = (await runs(of)).at(-1)!
    now = new Date(now.getTime() + 1000)
    fakes.fixer.set(run.sessionId!, {
      state: "turn_ended",
      lastMessage: { text, at: now.toISOString() },
    })
    await pass()
  }
  /** An issue whose newest run ended as given. */
  async function with_(state: FixState, data = {}) {
    const of = await reported(await setUp(), {
      status: "fix_running",
      fixerSince: now,
    })
    await makeFixRun(test.db, {
      issueId: of.issue.id,
      repoId: of.repo.id,
      state,
      startedAt: now,
      createdAt: now,
      updatedAt: now,
      ...data,
    })
    return of
  }

  it("1: triage cannot run on what the fixer has", async () => {
    const of = await working()
    await says(of, ASKS)
    expect(await said(of)).toBe("needs_you question fixer")
    expect(await buttons(of)).toBe(
      "[Yes, go on, Close as won’t change] Fix, Close, Hold",
    )

    const refused = await on(of, "review_issue")
    expect(refused).toMatchObject({ ok: false, code: "CONFLICT" })
    expect(await issuesToReview(test.db, of.orgId)).toEqual([])
    const [run] = await runs(of)
    expect(run!.state).toBe("paused")
    expect((await session(of)).stopped).toBe(false)
    expect(read).toBe(0)
  })

  it("2: a run whose pull request is with a person is live, and Fix goes on with it", async () => {
    const of = await with_("pr_for_human", {
      prNumber: 40,
      prUrl: "https://github.com/acme/shop/pull/40",
      branch: "claude/task-1",
      sessionId: "session_1",
    })
    expect(await said(of)).toMatch(/^needs_you \w+ fixer$/)
    const second = await queueFixRun(test.db, {
      issueId: of.issue.id,
      repoId: of.repo.id,
    })
    expect(second.ok && second.fixRun.id).toBe((await runs(of))[0]!.id)
    expect(await decide(of, { kind: "fix", repoId: of.repo.id })).toMatchObject(
      { ok: true, status: "fix_running" },
    )
    const all = await runs(of)
    const live = all.filter(({ state }) => state !== "cancelled")
    expect(live).toHaveLength(1)
    expect(live[0]).toMatchObject({ branch: "claude/task-1", prNumber: 40 })
  })

  it.each([
    ["failed", "No session started."],
    ["cancelled", null],
    ["branch_only", null],
  ] as const)("3: %s asks whether to try again", async (state, error) => {
    const of = await with_(state, {
      error,
      branch: "claude/task-1",
      finishedAt: now,
    })
    await pass(5)
    expect(await said(of)).toBe("needs_you question fixer")
    expect(await card(of)).toMatchObject({ question: "Try again?" })
    expect(await buttons(of)).toBe("[Fix] Close, Hold")

    // The same work goes on.
    const { act: fix } = (await card(of)).answers[0]!
    expect(fix).toMatchObject({ do: "approve" })
    await act(of, "approve_review", { number: of.issue.number })
    expect(await said(of)).toMatch(/^fixing/)
    expect((await runs(of)).at(-1)).toMatchObject({ branch: "claude/task-1" })
  })

  it("3: a branch that is merged later is done", async () => {
    const of = await with_("branch_only", {
      branch: "claude/task-1",
      baseBranch: "main",
      strategy: "branch_only",
      headSha: "sha1",
      finishedAt: now,
    })
    await pass(5)
    expect(await said(of)).toBe("needs_you question fixer")
    fakes.forge.diffs.set(`${of.repo.fullName}:main...sha1`, {
      files: [],
      additions: 0,
      deletions: 0,
    })
    await pass(15)
    expect(await said(of)).toMatch(/^done fixed/)
  })

  it("4: a hold stays until a person ends it, and Resume puts it back", async () => {
    const of = await working()
    await says(of, ASKS)
    const before = await card(of)
    expect(await on(of, "set_verdict").catch(() => null)).toMatchObject({
      ok: false,
    })
    expect(await decide(of, { kind: "hold" })).toMatchObject({ ok: true })
    expect((await card(of)).state).toMatchObject({
      state: "on_hold",
      says: expect.stringContaining("Sam"),
    })
    expect(await buttons(of)).toMatch(/Resume$/)

    // Neither the schedule nor another report ends it.
    const again = await ingestReport(test.db, {
      appId: of.app.id,
      channel: "api",
      text: "It still fails.",
      issueNumber: of.issue.number,
      reporter: { externalId: "someone", email: "someone@example.org" },
      now,
    })
    expect(again.ok).toBe(true)
    await pass(60)
    await reviewTick(test.db, now)
    await reviewsIdle()
    expect(await said(of)).toBe("on_hold held fixer")

    expect(await on(of, "resume_issue")).toMatchObject({ already: false })
    const after = await card(of)
    expect(after.state.title).toBe(before.state.title)
    expect(after.question).toBe(before.question)
    expect(after.answers).toEqual(before.answers)
    expect(await on(of, "resume_issue")).toMatchObject({ already: true })
  })

  it("4: a person's Triage ends the hold in their name", async () => {
    const of = await reported(await setUp())
    await decide(of, { kind: "hold" })
    expect(await buttons(of)).toBe("[] Triage, Fix, Close, Resume")
    expect(await on(of, "review_issue")).toMatchObject({ ok: true })
    expect(await said(of)).not.toMatch(/^on_hold/)
    expect(read).toBe(1)
    expect(
      await test.db.activityEntry.count({
        where: { issueId: of.issue.id, authorName: "Sam", body: "Resumed" },
      }),
    ).toBe(1)
  })

  it("4: a session at work pauses with the hold and goes on after it", async () => {
    const of = await working()
    await decide(of, { kind: "hold" })
    await pass()
    expect(await said(of)).toBe("on_hold held fixer")
    await on(of, "resume_issue")
    await pass()
    expect(await said(of)).toMatch(/^fixing \w+ fixer$/)
    expect(await runs(of)).toHaveLength(1)
  })

  it("4: a hold behind another issue is a wait, and ends by itself", async () => {
    const at = await setUp()
    const of = await reported(at)
    const other = await reported(at)
    await decide(of, { kind: "hold", waitsFor: other.issue.number })
    const { state } = await card(of)
    expect(state).toMatchObject({ state: "waiting", reason: "issue" })
    expect(state.says).toContain(`Shop #${other.issue.number}`)
    await act(at, "close_issue", {
      number: other.issue.number,
      reason: "not_a_bug",
    })
    await pass(5)
    expect(await said(of)).toMatch(/^triage/)
  })

  it("5: closing ends the session, and no pull request opens", async () => {
    const of = await working()
    const at = (await runs(of))[0]!
    await decide(of, { kind: "close", reason: "wont_fix" })
    expect(await said(of)).toBe("done wont_fix fixer")
    expect(fakes.fixer.sessions.get(at.sessionId!)!.stopped).toBe(true)
    fakes.forge.branches.add(`${of.repo.fullName}:claude/late`)
    fakes.fixer.set(at.sessionId!, {
      state: "turn_ended",
      branch: "claude/late",
    })
    await pass(5)
    await pass(5)
    expect((await runs(of))[0]).toMatchObject({
      state: "cancelled",
      prNumber: null,
    })
    expect(
      fakes.forge.calls.filter(
        ({ method }) =>
          /open.*pull|pull.*open|createPull/i.test(method) &&
          method !== "openPulls",
      ),
    ).toEqual([])

    // It is the fixer's again.
    await on(of, "reopen_issue")
    expect(await said(of)).toBe("needs_you question fixer")
    expect((await card(of)).question).toBe("Try again?")
  })

  it("5: one that no fixer had goes back to triage", async () => {
    const of = await reported(await setUp())
    await decide(of, { kind: "close", reason: "not_a_bug" })
    await on(of, "reopen_issue")
    expect(await said(of)).toMatch(/^triage \w+ triage$/)
    expect(await issuesToReview(test.db, of.orgId)).toHaveLength(1)
  })

  it("6: a reporter's answer starts triage, whatever the schedule", async () => {
    const at = await setUp()
    await test.db.organization.update({
      where: { id: at.orgId },
      data: { reviewFrequency: "manual", reviewOnArrival: false },
    })
    const of = await reported(at)
    await decide(of, { kind: "ask", question: "Which version?" })
    expect(await said(of)).toBe("waiting reporter triage")
    now = new Date(now.getTime() + 60_000)
    const back = await ingestReport(test.db, {
      appId: of.app.id,
      channel: "api",
      text: "Version 3.",
      reporter: {
        externalId: of.reporter.externalId,
        email: "someone@example.org",
      },
      issueNumber: of.issue.number,
      now,
    })
    expect(back).toMatchObject({ ok: true })
    expect(await said(of)).toBe("triage answered triage")
    now = new Date(now.getTime() + 60_000)
    await reviewTick(test.db, now)
    await reviewsIdle()
    expect(read).toBeGreaterThan(0)
  })

  it("7: the fixer's question shows though triage asked before", async () => {
    const of = await reported(await setUp(), { status: "waiting_review" })
    await test.db.verdict.create({
      data: {
        issueId: of.issue.id,
        source: "ai",
        kind: "human_review",
        state: "awaiting_review",
        ask: { ...ASK, question: "Is it wanted?" },
        createdAt: now,
      },
    })
    expect(await said(of)).toBe("needs_you question triage")
    await decide(of, { kind: "fix", repoId: of.repo.id })
    await pass()
    await says(of, ASKS)
    expect(await said(of)).toBe("needs_you question fixer")
    expect((await card(of)).question).toBe(ASK.question)
    expect(
      await test.db.verdict.count({
        where: { issueId: of.issue.id, state: "awaiting_review" },
      }),
    ).toBe(1)
  })

  it("8: a later tick repairs what settling did not write", async () => {
    // The run ended, and what came after it threw.
    const failed = await with_("failed", { error: "Lost.", finishedAt: now })
    expect(await said(failed)).toBe("needs_you failed fixer")
    await pass(5)
    expect(await said(failed)).toBe("needs_you question fixer")

    // And the other way round: nothing says that a fix runs.
    const live = await with_("session_running", { sessionId: "gone" })
    await test.db.issue.update({
      where: { id: live.issue.id },
      data: { status: "open", updatedAt: now },
    })
    await pass(5)
    expect(await said(live)).not.toMatch(/^triage/)
  })

  /** Its row was last written now, by the clock of the test. */
  const written = (of: Of) =>
    test.db.issue.update({
      where: { id: of.issue.id },
      data: { updatedAt: now },
    })
  const reopen = (of: Of) => on(of, "reopen_issue")
  const inMain = (of: Of, sha: string) =>
    fakes.forge.diffs.set(`${of.repo.fullName}:main...${sha}`, {
      files: [],
      additions: 0,
      deletions: 0,
    })
  const onBranch = (data = {}) =>
    with_("branch_only", {
      branch: "claude/task-1",
      baseBranch: "main",
      strategy: "branch_only",
      headSha: "sha1",
      finishedAt: now,
      ...data,
    })

  it("9: a branch merged before the issue was opened again solves nothing", async () => {
    const of = await onBranch()
    inMain(of, "sha1")
    await pass(15)
    expect(await said(of)).toMatch(/^done fixed/)

    // As the version before left it: closed by hand, the run never looked at.
    const old = await onBranch({ headSha: "sha2" })
    await decide(old, { kind: "close", reason: "fixed" })
    inMain(old, "sha2")
    now = new Date(now.getTime() + 60_000)
    await reopen(old)
    fakes.mail.length = 0
    for (let i = 0; i < 4; i++) await pass(15)
    expect(await said(old)).toBe("needs_you question fixer")
    expect((await card(old)).question).toBe("Try again?")
    expect(fakes.mail).toEqual([])
  })

  it("9: one merged after the issue was opened again solves it", async () => {
    const of = await onBranch()
    await decide(of, { kind: "close", reason: "fixed" })
    now = new Date(now.getTime() + 60_000)
    await reopen(of)
    await pass(15)
    expect(await said(of)).toBe("needs_you question fixer")
    inMain(of, "sha1")
    await pass(15)
    expect(await said(of)).toMatch(/^done fixed/)
  })

  it("9: the branch of an old run leaves the newer one at work", async () => {
    const of = await onBranch()
    await makeFixRun(test.db, {
      issueId: of.issue.id,
      repoId: of.repo.id,
      state: "session_running",
      sessionId: "session_9",
      startedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    fakes.fixer.sessions.set("session_9", {
      run: {} as never,
      poll: { state: "working" },
      stopped: false,
      archived: false,
      messages: [],
      declined: [],
    })
    inMain(of, "sha1")
    await pass(15)
    await pass(15)
    expect(await said(of)).toBe("fixing working fixer")
    expect((await runs(of)).at(-1)!.state).toBe("session_running")
  })

  it("10: the fixer goes on by itself once the other issue is over", async () => {
    const of = await with_("failed", { error: "Lost.", finishedAt: now })
    const other = await reported(of)
    await pass(5)
    await decide(of, { kind: "hold", waitsFor: other.issue.number })
    expect(await said(of)).toBe("waiting issue fixer")
    await pass(5)
    expect(await said(of)).toBe("waiting issue fixer")
    await act(of, "close_issue", {
      number: other.issue.number,
      reason: "not_a_bug",
    })
    await written(of)
    await pass(5)
    expect(await said(of)).toMatch(/^fixing/)
    expect(await runs(of)).toHaveLength(2)
  })

  it("10: a reporter's answer sends it on, however late the tick is", async () => {
    const of = await working()
    await says(of, ASKS)
    await decide(of, { kind: "ask", question: "Which version?" })
    expect(await said(of)).toBe("waiting reporter fixer")
    now = new Date(now.getTime() + 60_000)
    await ingestReport(test.db, {
      appId: of.app.id,
      channel: "api",
      text: "Version 3.",
      reporter: {
        externalId: of.reporter.externalId,
        email: "someone@example.org",
      },
      issueNumber: of.issue.number,
      now,
    })
    await written(of)
    await pass(10)
    expect(await said(of)).toMatch(/^fixing/)
    expect(await runs(of)).toMatchObject([{ state: "session_running" }])
    expect((await session(of)).messages.at(-1)).toContain("Version 3.")
  })

  it("11: a question that settling did not write is asked again", async () => {
    const failed = await with_("failed", { error: "Lost.", finishedAt: now })
    const asks = await working()
    await says(asks, ASKS)
    // What is left where Kaido stopped between the status and the question.
    for (const { issue } of [failed, asks]) {
      await test.db.verdict.deleteMany({ where: { issueId: issue.id } })
      await test.db.issue.update({
        where: { id: issue.id },
        data: { status: "waiting_review", updatedAt: now },
      })
    }
    await pass(5)
    expect((await card(failed)).question).toBe("Try again?")
    expect((await card(asks)).question).toBe(ASK.question)
    for (const of of [failed, asks]) {
      expect(await said(of)).toBe("needs_you question fixer")
    }
  })

  /** The database, where something happens right before a run starts. */
  function whenStarting(press: () => Promise<unknown>) {
    let pressed = false
    const db = test.db.$extends({
      query: {
        fixRun: {
          async updateMany({ args, query }) {
            if (args.data.state === "starting" && !pressed) {
              pressed = true
              await press()
            }
            return query(args)
          },
        },
      },
    })
    return { db: db as unknown as Db, pressed: () => pressed }
  }

  it("12: a hold pressed while a session goes on stops it", async () => {
    const of = await working()
    await says(of, ASKS)
    await decide(of, { kind: "fix", repoId: of.repo.id })
    const [before] = await runs(of)
    expect(before!.state).toBe("queued")
    const told = (await session(of)).messages.length
    now = new Date(now.getTime() + 60_000)
    const { db, pressed } = whenStarting(() => decide(of, { kind: "hold" }))
    await tick(db, now)
    expect(pressed()).toBe(true)
    expect(await said(of)).toMatch(/^on_hold/)
    expect((await session(of)).messages).toHaveLength(told)
    const [after] = await runs(of)
    expect(after).toMatchObject({ state: "queued", attempts: before!.attempts })
    await on(of, "resume_issue")
    await pass()
    expect(await said(of)).toBe("fixing working fixer")
    expect((await session(of)).messages).toHaveLength(told + 1)
  })

  it("12: a hold pressed while a session starts stops it", async () => {
    const of = await reported(await setUp())
    await decide(of, { kind: "fix", repoId: of.repo.id })
    now = new Date(now.getTime() + 60_000)
    const { db, pressed } = whenStarting(() => decide(of, { kind: "hold" }))
    await tick(db, now)
    expect(pressed()).toBe(true)
    await pass()
    expect(await said(of)).toMatch(/^on_hold/)
    const atWork = () =>
      [...fakes.fixer.sessions.values()].filter(({ stopped }) => !stopped)
    expect(atWork()).toEqual([])
    await on(of, "resume_issue")
    await pass()
    expect(await said(of)).toBe("fixing working fixer")
    expect(atWork()).toHaveLength(1)
    expect(await runs(of)).toHaveLength(1)
  })

  it("13: two presses of Try again at once make one run", async () => {
    const of = await with_("failed", { error: "Lost.", finishedAt: now })
    const { id } = (await runs(of))[0]!
    await Promise.all(
      [1, 2, 3].map(() => act(of, "retry_fix_run", { runId: id })),
    )
    expect(await runs(of)).toHaveLength(2)
  })

  it("14: one that is moved says Triage at once", async () => {
    const of = await with_("failed", { error: "Lost.", finishedAt: now })
    await pass(5)
    expect((await card(of)).question).toBe("Try again?")
    const kit = await makeApp(test.db, { name: "Kit", orgId: of.orgId })
    // An outage may be any app's.
    await test.db.issue.update({
      where: { id: of.issue.id },
      data: {
        outage: true,
        reports: { updateMany: { where: {}, data: { channel: "monitor" } } },
      },
    })
    now = new Date(now.getTime() + 60_000)
    expect(
      await act(of, "set_issue_app", {
        number: of.issue.number,
        app: kit.slug,
      }),
    ).toMatchObject({ ok: true })
    expect(await said(of)).toMatch(/^triage \w+ triage$/)
    await written(of)
    await pass(10)
    expect(await said(of)).toMatch(/^triage \w+ triage$/)
    expect((await card(of)).question).not.toBe("Try again?")
  })
})
