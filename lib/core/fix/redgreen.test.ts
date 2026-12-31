import { fail } from "@kaperkunde/next-kit"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { setConfidential } from "@/lib/core/issues/confidential"
import { issueDetail } from "@/lib/core/issues/detail"
import { applyDecision, approveReview } from "@/lib/core/review/execute"
import { createRequest } from "@/lib/core/trust/request"
import { withAsk } from "@/test/ask"
import { FIXERS } from "@/lib/strings/fixers"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeOrg,
  makeAdmin,
  makeApp,
  makeFixRun,
  makeIssue,
  makeRepo,
  makeReport,
} from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import type { Prisma } from "@/lib/generated/prisma/client"

import { addFixerComment } from "./comments"
import { reproduceIssue, retryFixRun, stopFixRun } from "./control"
import { pullRequestMerged } from "./hooks"
import { queueFixRun } from "./queue"
import { tick } from "./tick"

/** Red/green: a failing test first, then the fix that makes it pass. */

let test: TestDb
let fakes: ReturnType<typeof useFakes>
let now: Date
let by: { userId: string; name: string }

beforeAll(async () => {
  test = await createTestDb()
  const admin = await makeAdmin(test.db)
  by = { userId: admin.id, name: admin.name }
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  fakes = useFakes()
  now = new Date()
  await test.db.fixRun.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})

async function pass(minutes = 1) {
  now = new Date(now.getTime() + minutes * 60_000)
  await tick(test.db, now)
}

async function setUp(
  repoData: Partial<Prisma.RepoUncheckedCreateInput> = { redGreen: true },
  issueData: Partial<Prisma.IssueUncheckedCreateInput> = {},
) {
  const app = await makeApp(test.db, {
    // A stranger's report starts a fix here.
    orgId: (await makeOrg(test.db, { askUntrusted: false })).id,
  })
  const repo = await makeRepo(test.db, { appId: app.id, ...repoData })
  const issue = await makeIssue(test.db, {
    appId: app.id,
    status: "fix_running",
    kind: "bug",
    reviewedKind: "bug",
    testable: true,
    lastReviewedAt: new Date(),
    ...issueData,
  })
  await makeReport(test.db, { issueId: issue.id, text: "Export fails" })
  return { app, repo, issue }
}

type At = Awaited<ReturnType<typeof setUp>>

const read = (id: string) => test.db.fixRun.findUniqueOrThrow({ where: { id } })
const issueOf = (id: string) =>
  test.db.issue.findUniqueOrThrow({ where: { id } })

async function queue(at: At) {
  const queued = await queueFixRun(test.db, {
    issueId: at.issue.id,
    repoId: at.repo.id,
  })
  if (!queued.ok) throw new Error(queued.message)
  return queued.fixRun.id
}

async function reproduce(at: At) {
  const queued = await reproduceIssue(test.db, { issueId: at.issue.id })
  if (!queued.ok) throw new Error(queued.message)
  return queued.runId
}

/** The n-th session Kaido started. */
const started = (n: number) => [...fakes.fixer.sessions.values()][n]!.run

/** A branch the fixer pushed, and what differs on it. */
function branch(at: At, name: string, files: string[], since?: string) {
  fakes.forge.branches.add(`${at.repo.fullName}:${name}`)
  const key = since ? `${since}...${name}` : name
  fakes.forge.diffs.set(`${at.repo.fullName}:${key}`, {
    files,
    additions: files.length,
    deletions: 0,
  })
}

/** The run's session ends its turn. */
async function end(runId: string, text: string | null, pushed?: string) {
  const { sessionId } = await read(runId)
  fakes.fixer.set(sessionId!, {
    state: "turn_ended",
    ...(pushed ? { branch: pushed } : {}),
    ...(text
      ? {
          lastMessage: {
            text,
            at: new Date(now.getTime() + 1000).toISOString(),
          },
        }
      : {}),
  })
  await pass()
}

const YES = "KAIDO-REPRODUCED\ntest/export.test.ts fails on the date."
const NO = "KAIDO-NOT-REPRODUCED\nI exported three files. All were right."

/** Reproduces: the test branch is pushed and the session says so. */
async function red(at: At, id: string, name = "claude/test") {
  branch(at, name, ["test/export.test.ts"])
  await end(id, YES, name)
  await pass()
}

describe("a provider that cannot tell whether the test was pushed", () => {
  it("does not have it written again", async () => {
    const at = await setUp()
    const id = await reproduce(at)
    await pass()
    const { sessionId } = await read(id)
    const says = (unsure: { branch?: string }) =>
      fakes.fixer.set(sessionId!, {
        state: "turn_ended",
        unsure,
        lastMessage: {
          text: YES,
          at: new Date(now.getTime() + 1000).toISOString(),
        },
      })
    says({})
    await pass()
    await pass()
    expect(await read(id)).toMatchObject({
      state: "session_running",
      sessionId,
      error: FIXERS.pushUnknown,
    })
    branch(at, "codex/s-1", ["test/export.test.ts"])
    says({ branch: "codex/s-1" })
    await pass()
    expect(await read(id)).toMatchObject({
      state: "reproduced",
      testBranch: "codex/s-1",
    })
    expect(fakes.fixer.sessions.size).toBe(1)
  })
})

describe("who gets a reproduce step", () => {
  it.each([
    ["the box is off", { redGreen: false }, {}],
    ["the bug is not testable", { redGreen: true }, { testable: false }],
    [
      "it is not a bug",
      { redGreen: true },
      { kind: "feature" as const, reviewedKind: "feature" as const },
    ],
  ])("none when %s", async (_why, repo, issue) => {
    const at = await setUp(repo, issue)
    const id = await queue(at)
    expect(await read(id)).toMatchObject({ step: "fix" })
    await pass()
    expect(started(0).task).not.toContain("KAIDO-REPRODUCED")
  })

  it("is decided from the review itself, before anything is saved", async () => {
    const at = await setUp(
      { redGreen: true },
      {
        status: "open",
        kind: null,
        reviewedKind: null,
        testable: false,
        lastReviewedAt: null,
      },
    )
    const applied = await applyDecision(test.db, {
      issueId: at.issue.id,
      source: "ai",
      decision: { kind: "fix", repoId: at.repo.id, reasoning: "" },
      triage: { kind: "bug", severity: "S2", testable: true },
      now,
    })
    expect(applied.ok).toBe(true)
    const run = await test.db.fixRun.findFirstOrThrow({
      where: { issueId: at.issue.id },
    })
    expect(run.step).toBe("reproduce")
    expect((await issueOf(at.issue.id)).testable).toBe(true)
  })

  it("holds a person's kind over the review's", async () => {
    const at = await setUp(
      { redGreen: true },
      { status: "open", kind: "feature", kindByHand: true },
    )
    await applyDecision(test.db, {
      issueId: at.issue.id,
      source: "ai",
      decision: { kind: "fix", repoId: at.repo.id, reasoning: "" },
      triage: { kind: "bug", severity: "S2", testable: true },
      now,
    })
    const run = await test.db.fixRun.findFirstOrThrow({
      where: { issueId: at.issue.id },
    })
    expect(run.step).toBe("fix")
  })
})

describe("a confidential issue", () => {
  const hide = (at: At) =>
    setConfidential(test.db, {
      issueId: at.issue.id,
      confidential: true,
      by,
      now,
    })

  it("is fixed at once: its test comes with the fix", async () => {
    const at = await setUp({ redGreen: true }, { confidential: true })
    const id = await queue(at)
    await pass()
    expect(await read(id)).toMatchObject({ step: "fix" })
    expect(started(0).task).not.toContain("KAIDO-REPRODUCED")
    expect(started(0).task).toContain("only together with the fix")
  })

  it("is not reproduced on its own", async () => {
    const at = await setUp({ redGreen: true }, { confidential: true })
    expect(
      await reproduceIssue(test.db, { issueId: at.issue.id }),
    ).toMatchObject({ ok: false, code: "CONFLICT" })
    expect(
      await queueFixRun(test.db, {
        issueId: at.issue.id,
        repoId: at.repo.id,
        reproduceOnly: true,
      }),
    ).toMatchObject({ ok: false, code: "CONFLICT" })
    expect((await issueDetail(test.db, at.issue.id)).canReproduce).toBe(false)
    expect(await test.db.fixRun.count()).toBe(0)
  })

  it("stops the session on the test and fixes it with a new one", async () => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    const first = (await read(id)).sessionId!
    expect((await hide(at)).ok).toBe(true)
    expect(fakes.fixer.sessions.get(first)).toMatchObject({
      stopped: true,
      archived: true,
      messages: [],
    })
    await pass()
    expect(await read(id)).toMatchObject({
      step: "fix",
      state: "session_running",
      attempts: 1,
    })
    expect(started(1).baseBranch).toBe("main")
    expect(started(1).task).toContain("keeps this issue confidential")
  })

  it("turns a run that waits for its test into a fix", async () => {
    const at = await setUp()
    const id = await queue(at)
    expect((await read(id)).step).toBe("reproduce")
    await hide(at)
    await pass()
    await pass()
    expect(await read(id)).toMatchObject({ step: "fix" })
    expect(fakes.fixer.sessions.size).toBe(1)
    expect(started(0).task).not.toContain("KAIDO-REPRODUCED")
  })

  it("ends a run that was only to reproduce it", async () => {
    const at = await setUp({}, { status: "open" })
    const id = await reproduce(at)
    await pass()
    await hide(at)
    expect(await read(id)).toMatchObject({ state: "cancelled" })
    expect(started(0)).toBeDefined()
    expect([...fakes.fixer.sessions.values()][0]!.stopped).toBe(true)
  })
})

describe("reproduce, then fix", () => {
  it("runs two sessions in one run", async () => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    expect(started(0).task).toContain("Change no product code")
    expect(started(0).baseBranch).toBe("main")

    await red(at, id)
    expect(await read(id)).toMatchObject({
      state: "session_running",
      step: "fix",
      testResult: "reproduced",
      testBranch: "claude/test",
      testSha: "sha:claude/test",
      testFiles: ["test/export.test.ts"],
      attempts: 1,
    })
    expect(started(1).baseBranch).toBe("claude/test")
    expect(started(1).task).toContain("Start from the branch `claude/test`")
    expect(fakes.forge.pullRequests).toEqual([])

    branch(at, "claude/fix", ["test/export.test.ts", "src/export.ts"])
    await end(id, "Done.", "claude/fix")
    await pass()
    expect(await read(id)).toMatchObject({ state: "pr_open" })
    expect(fakes.forge.pullRequests).toMatchObject([
      { head: "claude/fix", base: "main" },
    ])
  })

  it.each([
    ["is the same as it, or only changes the test", []],
    ["only merged the base branch", ["src/other.ts"]],
  ])("never delivers a fix branch that %s", async (_why, sinceTest) => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    await red(at, id)
    branch(at, "claude/fix", ["test/export.test.ts"])
    branch(at, "claude/fix", sinceTest, "claude/test")
    await end(id, "Done.", "claude/fix")
    await end(id, "Done.", "claude/fix")
    expect((await read(id)).state).toBe("failed")
    expect(fakes.forge.pullRequests).toEqual([])
  })

  it("delivers a fix that merged a base branch which moved a lot", async () => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    await red(at, id)
    branch(at, "claude/fix", ["test/export.test.ts", "src/export.ts"])
    const moved = Array.from({ length: 300 }, (_, i) => `src/${i}.ts`)
    branch(at, "claude/fix", moved, "claude/test")
    await end(id, "Done.", "claude/fix")
    await pass()
    expect(await read(id)).toMatchObject({ state: "pr_open" })
  })

  it("never delivers the test branch itself", async () => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    await red(at, id)
    await end(id, "Done.", "claude/test")
    await end(id, "Done.", "claude/test")
    expect((await read(id)).state).toBe("failed")
    expect(fakes.forge.pullRequests).toEqual([])
  })

  it("asks again when the session does not say, or pushes nothing", async () => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    branch(at, "claude/test", ["test/export.test.ts"])
    await end(id, "I had a look.", "claude/test")
    expect((await read(id)).step).toBe("reproduce")
    await end(id, YES)
    expect((await read(id)).state).toBe("failed")
    expect((await issueOf(at.issue.id)).status).toBe("waiting_review")
  })

  it("does not use a test that changes protected files", async () => {
    const at = await setUp({ redGreen: true, protectedPaths: ["infra/**"] })
    const id = await queue(at)
    await pass()
    branch(at, "claude/test", ["infra/x.yml"])
    await end(id, YES, "claude/test")
    await pass()
    expect(await read(id)).toMatchObject({
      testResult: "not_reproduced",
      testBranch: null,
      // The session's own words, without Kaido's.
      testNote: "test/export.test.ts fails on the date.",
    })
    expect(started(1).baseBranch).toBe("main")
    expect(started(1).task).toContain("its test could not be used")
  })

  it("tells a person why a test could not be used", async () => {
    const at = await setUp({
      redGreen: true,
      onlyReproduced: true,
      protectedPaths: ["infra/**"],
    })
    const id = await queue(at)
    await pass()
    branch(at, "claude/test", ["infra/x.yml"])
    await end(id, YES, "claude/test")
    const { awaiting } = await issueDetail(test.db, at.issue.id)
    expect(awaiting!.reasoning).toContain("could not be used")
    expect(awaiting!.fixerNote).toBe("test/export.test.ts fails on the date.")
  })

  it("keeps what each of the two sessions was given", async () => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    await red(at, id)
    expect(await read(id)).toMatchObject({
      testTaskText: started(0).task,
      taskText: started(1).task,
    })
  })

  it("looks for the cause, with the notes, when it cannot be reproduced", async () => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    await end(id, NO)
    await pass()
    expect(await read(id)).toMatchObject({
      step: "fix",
      state: "session_running",
      testResult: "not_reproduced",
    })
    expect(started(1).baseBranch).toBe("main")
    expect(started(1).task).toContain("All were right.")
    expect(started(1).task).toContain("only if you find the cause in the code")

    // It found none, so it does not guess.
    await end(id, withAsk("KAIDO-ABANDON: needs_person\nNo cause in the code."))
    expect((await read(id)).state).toBe("paused")
    expect((await issueOf(at.issue.id)).status).toBe("waiting_review")
  })

  it("asks a person instead, when only reproduced bugs are fixed", async () => {
    const at = await setUp({ redGreen: true, onlyReproduced: true })
    const id = await queue(at)
    await pass()
    await end(id, NO)
    await pass()
    expect((await read(id)).state).toBe("not_reproduced")
    expect(fakes.fixer.sessions.size).toBe(1)
    expect((await issueOf(at.issue.id)).status).toBe("waiting_review")
    const detail = await issueDetail(test.db, at.issue.id)
    expect(detail.awaiting).toMatchObject({
      recommended: { kind: "fix", repoId: at.repo.id },
      fixerNote: "I exported three files. All were right.",
      fixerNoteStep: "reproduce",
    })
    expect(detail.awaiting!.reasoning).not.toContain("three files")

    // A person who has read it may fix it without a test.
    expect(await approveReview(test.db, { issueId: at.issue.id, by })).toEqual({
      ok: true,
      already: false,
    })
    const next = await test.db.fixRun.findFirstOrThrow({
      where: { issueId: at.issue.id, id: { not: id } },
    })
    expect(next).toMatchObject({
      step: "fix",
      testResult: "not_reproduced",
    })
    await pass()
    expect(started(1).task).toContain("All were right.")
    expect(started(1).task).toContain("only if you find the cause in the code")
  })

  it("says that the reproducer wrote it when it needs a person", async () => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    await end(
      id,
      withAsk("KAIDO-ABANDON: needs_person\nWhich time zone is meant?"),
    )
    expect((await issueDetail(test.db, at.issue.id)).awaiting).toMatchObject({
      fixerNote: "Which time zone is meant?",
      fixerNoteStep: "reproduce",
    })
  })

  it("lets a reproducer abandon", async () => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    await end(id, "KAIDO-ABANDON: not_a_bug\nDates are meant to be UTC.")
    expect(await read(id)).toMatchObject({
      state: "abandoned",
      abandonReason: "not_a_bug",
    })
    expect(await issueOf(at.issue.id)).toMatchObject({
      status: "closed",
      closeReason: "not_a_bug",
    })
  })

  it("takes one run at a time where the limit is one", async () => {
    const at = await setUp({ redGreen: true, parallelFixes: 1 })
    const first = await queue(at)
    const other = await makeIssue(test.db, {
      appId: at.app.id,
      status: "fix_running",
    })
    const second = await queue({ ...at, issue: other })
    await pass()
    await red(at, first)
    expect((await read(second)).state).toBe("queued")
    expect(fakes.fixer.sessions.size).toBe(2)
  })
})

describe("reproduce on its own", () => {
  const waiting = () =>
    setUp({ redGreen: false }, { status: "waiting_review", testable: false })

  it("keeps the branch, shows it, and leaves the issue alone", async () => {
    const at = await waiting()
    const id = await reproduce(at)
    await pass()
    await red(at, id)
    expect(await read(id)).toMatchObject({
      state: "reproduced",
      testResult: "reproduced",
      testBranch: "claude/test",
    })
    expect(fakes.fixer.sessions.size).toBe(1)
    expect(fakes.forge.pullRequests).toEqual([])
    expect((await issueOf(at.issue.id)).status).toBe("waiting_review")
    expect(
      (await issueDetail(test.db, at.issue.id)).reproduction,
    ).toMatchObject({
      runId: id,
      repoId: at.repo.id,
      result: "reproduced",
      branch: "claude/test",
      note: "test/export.test.ts fails on the date.",
    })

    // A later fix starts from it.
    await applyDecision(test.db, {
      issueId: at.issue.id,
      source: "human",
      by,
      decision: { kind: "fix", repoId: at.repo.id, reasoning: "" },
      now,
    })
    await pass()
    expect(started(1).baseBranch).toBe("claude/test")
  })

  it("leaves the issue alone when the reproducer abandons", async () => {
    const at = await waiting()
    const id = await reproduce(at)
    await pass()
    await end(id, "KAIDO-ABANDON: already_fixed\nFixed last week.")
    expect((await read(id)).state).toBe("abandoned")
    expect((await issueOf(at.issue.id)).status).toBe("waiting_review")
    expect(
      (await issueDetail(test.db, at.issue.id)).reproduction,
    ).toMatchObject({ abandonReason: "already_fixed" })
  })

  it("is only for a reviewed bug, once at a time", async () => {
    for (const issue of [
      { lastReviewedAt: null },
      { kind: "question" as const },
      { status: "closed" as const },
    ]) {
      const at = await setUp({}, { status: "open", ...issue })
      expect(
        await reproduceIssue(test.db, { issueId: at.issue.id }),
      ).toMatchObject({ ok: false })
    }
    const at = await setUp({}, { status: "open" })
    const id = await reproduce(at)
    expect(await reproduce(at)).toBe(id)
    const busy = await setUp({})
    await queue(busy)
    expect(
      await reproduceIssue(test.db, { issueId: busy.issue.id }),
    ).toMatchObject({ ok: false })
  })

  it("does not stand in for a fix that is asked for while it waits", async () => {
    const at = await waiting()
    const first = await reproduce(at)
    const second = await queue(at)
    expect(second).not.toBe(first)
    await pass()
    await red(at, first)
    await pass()
    expect(started(1).baseBranch).toBe("claude/test")
  })

  it("is tried again as a reproduce run", async () => {
    const at = await waiting()
    const id = await reproduce(at)
    await test.db.fixRun.update({ where: { id }, data: { state: "failed" } })
    const again = await retryFixRun(test.db, id)
    if (!again.ok) throw new Error(again.message)
    expect(await read(again.runId)).toMatchObject({
      reproduceOnly: true,
      step: "reproduce",
    })
    expect((await issueOf(at.issue.id)).status).toBe("waiting_review")
  })

  it.each([
    ["the branch moved", "move"],
    ["a fix was merged since", "merge"],
  ])("is not used once %s", async (_why, what) => {
    const at = await waiting()
    const id = await reproduce(at)
    await pass()
    await red(at, id)
    if (what === "move") {
      fakes.forge.heads.set(`${at.repo.fullName}:claude/test`, "other")
    } else {
      await test.db.fixRun.create({
        data: {
          orgId: at.issue.orgId,
          number: 999,
          issueId: at.issue.id,
          repoId: at.repo.id,
          strategy: "pr",
          baseBranch: "main",
          state: "merged",
          createdAt: new Date(now.getTime() + 1000),
        },
      })
    }
    await queue(at)
    await pass()
    expect(started(1).baseBranch).toBe("main")
  })
})

describe("trusted requests", () => {
  async function trusted() {
    const app = await makeApp(test.db)
    const repo = await makeRepo(test.db, { appId: app.id, redGreen: true })
    const created = await createRequest(test.db, {
      orgId: app.orgId,
      app: app.slug,
      text: "The export crashes",
      by,
      throughMcp: false,
      now,
    })
    if (!created.ok) throw new Error(created.message)
    const issue = await test.db.issue.findFirstOrThrow({
      where: { appId: app.id },
    })
    return { app, repo, issue }
  }

  const fixIt = (at: At) =>
    applyDecision(test.db, {
      issueId: at.issue.id,
      source: "ai",
      decision: { kind: "fix", repoId: at.repo.id, reasoning: "" },
      triage: { kind: "bug", severity: "S2", testable: true },
      now,
    })

  it("never starts from a test that public reports led to", async () => {
    const at = await trusted()
    await test.db.issue.update({
      where: { id: at.issue.id },
      data: { kind: "bug", lastReviewedAt: now },
    })
    const id = await reproduce(at)
    await pass()
    await red(at, id)
    await fixIt(at)
    await pass()
    expect(started(1).baseBranch).toBe("main")
    expect(started(1).task).toContain("Change no product code")
    expect(started(1).task).not.toContain("date.")
  })

  it("is one run, with both sessions trusted", async () => {
    const at = await trusted()
    await fixIt(at)
    await pass()
    const run = await test.db.fixRun.findFirstOrThrow({
      where: { issueId: at.issue.id },
    })
    expect(run.trustedPerson).not.toBeNull()
    await red(at, run.id)
    expect(await test.db.fixRun.count()).toBe(1)
    expect(started(1).task).toContain("Do not read issues")
    expect(started(0).task).toContain("Do not read issues")
  })

  /** Bo, another admin, asks in the same issue. Without Bo, it is not trusted. */
  async function alsoAskedBy(at: At) {
    const bo = await makeAdmin(test.db)
    await makeReport(test.db, {
      issueId: at.issue.id,
      channel: "admin",
      adminId: bo.id,
      text: "Bo says the date is wrong",
    })
    return () => test.db.user.delete({ where: { id: bo.id } })
  }

  it("does not fix from a test whose report lost its trust", async () => {
    const at = await trusted()
    const lapse = await alsoAskedBy(at)
    await fixIt(at)
    await pass()
    expect(started(0).task).toContain("Bo says")
    const run = await test.db.fixRun.findFirstOrThrow()
    await lapse()
    await red(at, run.id)
    expect((await read(run.id)).state).toBe("cancelled")
    expect(fakes.fixer.sessions.size).toBe(1)
    expect((await issueOf(at.issue.id)).status).toBe("waiting_review")
  })

  it("checks a test it took over again before it starts", async () => {
    const at = await trusted()
    const lapse = await alsoAskedBy(at)
    await fixIt(at)
    await pass()
    const first = await test.db.fixRun.findFirstOrThrow()
    await red(at, first.id)
    await stopFixRun(test.db, first.id, by.name, now)
    const again = await retryFixRun(test.db, first.id)
    if (!again.ok) throw new Error(again.message)
    // Its session cannot be gone back to: a new one would read the test.
    fakes.fixer.set((await read(again.runId)).sessionId!, { state: "gone" })
    fakes.fixer.signedIn = false
    await pass()
    expect(await read(again.runId)).toMatchObject({
      state: "queued",
      testBranch: "claude/test",
    })
    await lapse()
    fakes.fixer.signedIn = true
    await pass()
    expect((await read(again.runId)).state).toBe("cancelled")
    expect(fakes.fixer.sessions.size).toBe(2)
  })
})

describe("a test branch that changed", () => {
  it("is not fixed from in the same run", async () => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    await red(at, id)
    await test.db.fixRun.update({
      where: { id },
      data: { state: "starting", attempts: 1, sessionId: null },
    })
    fakes.forge.heads.set(`${at.repo.fullName}:claude/test`, "other")
    await pass()
    expect((await read(id)).state).toBe("failed")
    expect(fakes.fixer.sessions.size).toBe(2)
  })
})

describe("stopping", () => {
  it("ends both steps while the test is being written", async () => {
    const at = await setUp()
    const id = await queue(at)
    const other = await makeIssue(test.db, {
      appId: at.app.id,
      status: "fix_running",
    })
    const next = await queue({ ...at, issue: other })
    await pass()
    branch(at, "claude/test", ["test/export.test.ts"])
    expect(await stopFixRun(test.db, id, by.name, now)).toMatchObject({
      ok: true,
    })
    const first = [...fakes.fixer.sessions.values()][0]!
    expect(first).toMatchObject({ stopped: true, archived: true })
    // Its last word comes too late to count.
    first.poll = {
      state: "turn_ended",
      branch: "claude/test",
      lastMessage: { text: YES },
    }
    await pass()
    await pass()
    expect(await read(id)).toMatchObject({
      state: "cancelled",
      step: "reproduce",
      testResult: null,
      testBranch: null,
    })
    expect((await issueOf(at.issue.id)).status).toBe("waiting_review")
    expect(fakes.forge.pullRequests).toEqual([])
    // The repository is free for the next one.
    expect((await read(next)).state).toBe("session_running")
    expect(fakes.fixer.sessions.size).toBe(2)
  })

  it("holds between the two sessions", async () => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    fakes.fixer.signedIn = false
    await red(at, id)
    expect(await read(id)).toMatchObject({
      state: "starting",
      step: "fix",
      taskText: null,
      testTaskText: started(0).task,
    })
    await stopFixRun(test.db, id, by.name, now)
    fakes.fixer.signedIn = true
    await pass()
    expect((await read(id)).state).toBe("cancelled")
    expect(fakes.fixer.sessions.size).toBe(1)
    expect(fakes.forge.pullRequests).toEqual([])
  })

  it("starts no fix when the issue was closed in between", async () => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    await test.db.issue.update({
      where: { id: at.issue.id },
      data: { status: "closed" },
    })
    await red(at, id)
    expect((await read(id)).state).toBe("cancelled")
    expect(fakes.fixer.sessions.size).toBe(1)
    expect((await issueOf(at.issue.id)).status).toBe("closed")
  })
})

describe("what comes in between the two sessions", () => {
  it("reaches each session once", async () => {
    const at = await setUp()
    const id = await queue(at)
    const say = (body: string) =>
      addFixerComment(test.db, { issueId: at.issue.id, body, by, now })
    await say("Before both")
    await pass()
    await say("During the first")
    fakes.fixer.signedIn = false
    await red(at, id)
    await say("Between them")
    await makeReport(test.db, { issueId: at.issue.id, text: "Also for PDF" })
    fakes.fixer.signedIn = true
    await pass()
    await say("During the second")
    await pass()
    const [first, second] = [...fakes.fixer.sessions.values()]
    const had = (session: typeof first, body: string) =>
      [session!.run.task, ...session!.messages].join("\n").split(body).length -
      1
    expect(
      [
        "Before both",
        "During the first",
        "Between them",
        "During the second",
      ].map((body) => [had(first, body), had(second, body)]),
    ).toEqual([
      [1, 1],
      [1, 1],
      [0, 1],
      [0, 1],
    ])
    expect(second!.run.task).toContain("Also for PDF")
  })
})

describe("a forge that refuses", () => {
  it.each(["its own test", "an earlier run's test"])(
    "does not hold the repository for ever over %s",
    async (which) => {
      const at = await setUp()
      let id: string
      if (which === "its own test") {
        id = await queue(at)
        await pass()
        fakes.fixer.signedIn = false
        await red(at, id)
        fakes.fixer.signedIn = true
      } else {
        const first = await reproduce(at)
        await pass()
        await red(at, first)
        id = await queue(at)
      }
      fakes.forge.getBranch = async () => fail("UNAVAILABLE", "Not now.")
      await pass(5)
      // Not at the first refusal.
      expect(await read(id)).toMatchObject({ blockedOn: "Not now." })
      expect(["queued", "starting"]).toContain((await read(id)).state)
      for (let hour = 0; hour < 3; hour++) await pass(60)
      expect((await read(id)).state).toBe("failed")
      expect((await issueOf(at.issue.id)).status).toBe("waiting_review")
    },
  )
})

describe("a branch that is not this run's work", () => {
  it("is not delivered when it holds an earlier run's failing test", async () => {
    const at = await setUp({ redGreen: false }, { status: "open" })
    const first = await reproduce(at)
    await pass()
    await red(at, first)
    // Not what it was: the fix starts from main, and hands in that branch.
    fakes.forge.heads.set(`${at.repo.fullName}:claude/test`, "other")
    const id = await queue(at)
    await pass()
    expect(started(1).baseBranch).toBe("main")
    await end(id, "Done.", "claude/test")
    await end(id, "Done.", "claude/test")
    expect((await read(id)).state).toBe("failed")
    expect(fakes.forge.pullRequests).toEqual([])
  })

  it("is not a failing test when it is an earlier run's fix", async () => {
    const at = await setUp()
    await makeFixRun(test.db, {
      issueId: at.issue.id,
      repoId: at.repo.id,
      state: "merged",
      branch: "claude/fix",
    })
    const id = await queue(at)
    await pass()
    branch(at, "claude/fix", ["src/export.ts"])
    await end(id, YES, "claude/fix")
    expect(await read(id)).toMatchObject({
      step: "reproduce",
      testResult: null,
    })
  })
})

it("does not start from a test whose fix was merged later on", async () => {
  const at = await setUp({}, { status: "open" })
  await makeFixRun(test.db, {
    issueId: at.issue.id,
    repoId: at.repo.id,
    state: "pr_for_human",
    prNumber: 7,
    createdAt: new Date(Date.now() - 60_000),
  })
  const id = await reproduce(at)
  await pass()
  await red(at, id)
  await pullRequestMerged(test.db, { repoId: at.repo.id, prNumber: 7 })
  // It came back.
  await test.db.issue.update({
    where: { id: at.issue.id },
    data: { status: "fix_running", closeReason: null },
  })
  await queue(at)
  await pass()
  expect(started(1).baseBranch).toBe("main")
})

it("does not close an issue over a test that was pushed", async () => {
  const at = await setUp()
  const id = await queue(at)
  await pass()
  branch(at, "claude/test", ["test/export.test.ts"])
  const text = "KAIDO-ABANDON: not_a_bug\nIt is meant to be so."
  await end(id, text, "claude/test")
  expect((await issueOf(at.issue.id)).status).toBe("fix_running")
  await end(id, text, "claude/test")
  expect((await read(id)).state).toBe("failed")
  expect((await issueOf(at.issue.id)).status).toBe("waiting_review")
})

it("does not merge what a person wanted as a pull request", async () => {
  const at = await setUp(
    {
      redGreen: true,
      onlyReproduced: true,
      strategy: "merge_dev",
      targetBranch: "dev",
      rulesChooseDelivery: true,
    },
    { status: "open" },
  )
  const decided = await applyDecision(test.db, {
    issueId: at.issue.id,
    source: "human",
    by,
    decision: {
      kind: "fix",
      repoId: at.repo.id,
      delivery: "pr",
      reasoning: "",
    },
    now,
  })
  if (!decided.ok) throw new Error(decided.message)
  const run = await test.db.fixRun.findFirstOrThrow()
  expect(run.strategy).toBe("pr")
  await pass()
  await end(run.id, NO)
  await approveReview(test.db, { issueId: at.issue.id, by, now })
  const next = await test.db.fixRun.findFirstOrThrow({
    where: { id: { not: run.id } },
  })
  expect(next.strategy).toBe("pr")
})

it("reproduces once for two clicks at the same moment", async () => {
  const at = await setUp({}, { status: "open" })
  const [one, two] = await Promise.all([reproduce(at), reproduce(at)])
  expect(one).toBe(two)
  expect(await test.db.fixRun.count()).toBe(1)
})
