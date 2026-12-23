import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { issueDetail } from "@/lib/core/issues/detail"
import { applyDecision, approveReview } from "@/lib/core/review/execute"
import { createRequest } from "@/lib/core/trust/request"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeIssue,
  makeRepo,
  makeReport,
} from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import type { Prisma } from "@/lib/generated/prisma/client"

import { reproduceIssue, retryFixRun } from "./control"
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
  const app = await makeApp(test.db)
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
    branch(at, "claude/fix", ["src/export.ts"], "claude/test")
    await end(id, "Done.", "claude/fix")
    await pass()
    expect(await read(id)).toMatchObject({ state: "pr_open" })
    expect(fakes.forge.pullRequests).toMatchObject([
      { head: "claude/fix", base: "main" },
    ])
  })

  it.each([
    ["is the same as it", []],
    ["only changes the test", ["test/export.test.ts"]],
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
    expect((await issueOf(at.issue.id)).status).toBe("open")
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
    })
    expect(started(1).baseBranch).toBe("main")
  })

  it("fixes anyway, with the notes, when it cannot be reproduced", async () => {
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

  it("takes one run per repository at a time", async () => {
    const at = await setUp()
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

  it("is one run for the daily limit, with both sessions trusted", async () => {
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
})

describe("a test branch that changed", () => {
  it("is not fixed from in the same run", async () => {
    const at = await setUp()
    const id = await queue(at)
    await pass()
    await red(at, id)
    await test.db.fixRun.update({
      where: { id },
      data: { state: "starting", attempts: 1 },
    })
    fakes.forge.heads.set(`${at.repo.fullName}:claude/test`, "other")
    await pass()
    expect((await read(id)).state).toBe("failed")
    expect(fakes.fixer.sessions.size).toBe(2)
  })
})
