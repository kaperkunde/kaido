import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { FixerPoll } from "@/lib/core/contracts/fixer"
import { updateFixer } from "@/lib/core/fix/providers"
import { queueFixRun } from "@/lib/core/fix/queue"
import { tick } from "@/lib/core/fix/tick"
import { overrides } from "@/lib/core/overrides"
import type { Prisma } from "@/lib/generated/prisma/client"
import { BY_SESSION, UNANSWERED } from "@/lib/strings/review"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeApp,
  makeIssue,
  makeOrg,
  makeReport,
  makeRepo,
} from "@/test/factories"
import { fakeFixer, resetOverrides, useFakes } from "@/test/fakes"

import { lookAt, reviewIssue, startReviewRun } from "./run"
import { triageOff } from "./session-queue"
import { saidVerdict, triageTask } from "./session-task"
import { TRIAGE_TIMEOUT_MS } from "./sessions"

/** Triage by sessions, in the fixer's queue. No model is set up in any test. */

const MINUTE = 60_000

let test: TestDb
let fixer: ReturnType<typeof useFakes>["fixer"]
let forge: ReturnType<typeof useFakes>["forge"]
let now: Date

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  ;({ fixer, forge } = useFakes())
  now = new Date()
  await test.db.reviewRun.deleteMany()
  await test.db.fixRun.deleteMany()
  await test.db.fixerConnection.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})

async function pass(minutes = 1) {
  now = new Date(now.getTime() + minutes * MINUTE)
  await tick(test.db, now)
}

async function setup(
  repoData: Partial<Prisma.RepoUncheckedCreateInput> = {},
  orgData: Parameters<typeof makeOrg>[1] = {},
) {
  const org = await makeOrg(test.db, {
    triageBy: "sessions",
    askUntrusted: false,
    ...orgData,
  })
  const app = await makeApp(test.db, { orgId: org.id })
  const repo = await makeRepo(test.db, {
    appId: app.id,
    parallelFixes: 1,
    ...repoData,
  })
  return { org, app, repo }
}
type World = Awaited<ReturnType<typeof setup>>

async function issueOf({ app }: World, text = "The export fails", data = {}) {
  const issue = await makeIssue(test.db, {
    appId: app.id,
    reportCount: 1,
    ...data,
  })
  await makeReport(test.db, { issueId: issue.id, text })
  return issue
}

async function run({ org }: World) {
  const started = await startReviewRun(test.db, {
    orgId: org.id,
    trigger: "manual",
  })
  if (!started.ok) throw new Error(started.message)
  return started
}

const rowOf = (issueId: string) =>
  test.db.triageSession.findFirstOrThrow({
    where: { issueId },
    orderBy: { createdAt: "desc" },
  })
const runById = (id: string) =>
  test.db.reviewRun.findUniqueOrThrow({ where: { id } })
const issueById = (id: string) =>
  test.db.issue.findUniqueOrThrow({ where: { id } })

const close = {
  kind: "close",
  reason: "not_a_bug",
  reasoning: "It works as designed.",
  title: "Export fails",
  publicSummary: "The export works.",
  reporterMessage: "This works as designed.",
}
const said = (given: unknown): FixerPoll => ({
  state: "turn_ended",
  lastMessage: {
    text: `KAIDO-VERDICT:\n${JSON.stringify(given)}`,
    at: new Date(now.getTime() + 1000).toISOString(),
  },
})
const sessionIds = () => [...fixer.sessions.keys()]
const last = () => sessionIds().at(-1)!

describe("triage by a session", () => {
  it("judges an issue without any model, and ends its run", async () => {
    const world = await setup()
    const issue = await issueOf(world)
    const { runId, queued } = await run(world)
    expect(queued).toBe(1)
    expect(await runById(runId)).toMatchObject({
      pending: [issue.id],
      finishedAt: null,
      model: null,
    })
    await pass()
    expect(fixer.sessions.size).toBe(1)
    const { run: started } = fixer.sessions.get(last())!
    expect(started.repo).toBe(world.repo.fullName)
    expect(started.task).toContain("The export fails")
    expect(started.task).toContain("KAIDO-VERDICT:")
    expect(await rowOf(issue.id)).toMatchObject({
      state: "running",
      fixerId: "install",
    })

    fixer.set(last(), said(close))
    await pass()
    expect(await issueById(issue.id)).toMatchObject({
      status: "closed",
      closeReason: "not_a_bug",
    })
    const done = await runById(runId)
    expect(done).toMatchObject({
      pending: [],
      issuesReviewed: 1,
      counts: { "close:not_a_bug": 1 },
      error: null,
    })
    expect(done.finishedAt).not.toBeNull()
    expect(await rowOf(issue.id)).toMatchObject({
      state: "done",
      activeKey: null,
    })
    expect(fixer.sessions.get(last())!.archived).toBe(true)
  })

  it.each([
    ["queues the fix it decides on", false, "fix_running", 1],
    [
      "leaves a fix to a person where the app says so",
      true,
      "waiting_review",
      0,
    ],
  ])("%s", async (_, alwaysReviewFixes, status, fixes) => {
    const world = await setup()
    await test.db.app.update({
      where: { id: world.app.id },
      data: { alwaysReviewFixes },
    })
    const issue = await issueOf(world)
    await run(world)
    await pass()
    fixer.set(
      last(),
      said({
        kind: "fix",
        repoId: world.repo.id,
        reasoning: "It is broken.",
        title: "Export fails",
        publicSummary: "The export fails.",
      }),
    )
    await pass()
    expect((await issueById(issue.id)).status).toBe(status)
    expect(await test.db.fixRun.count()).toBe(fixes)
  })

  it("says that it is in line when one issue is triaged again", async () => {
    const world = await setup()
    const issue = await issueOf(world)
    expect(await reviewIssue(test.db, { issueId: issue.id })).toMatchObject({
      ok: true,
      queued: true,
    })
    expect(await reviewIssue(test.db, { issueId: issue.id })).toMatchObject({
      ok: false,
      code: "CONFLICT",
    })
  })

  it("takes each issue once, also when a second run starts", async () => {
    const world = await setup()
    const first = await issueOf(world)
    expect((await run(world)).queued).toBe(1)
    const second = await issueOf(world, "The import fails")
    expect((await run(world)).queued).toBe(1)
    expect(
      await test.db.triageSession.count({ where: { issueId: first.id } }),
    ).toBe(1)
    expect((await rowOf(second.id)).state).toBe("queued")
  })

  it("ends a run with nothing to do at once", async () => {
    const { runId, queued } = await run(await setup())
    expect(queued).toBe(0)
    expect((await runById(runId)).finishedAt).not.toBeNull()
  })
})

describe("one queue with the fixes", () => {
  async function fix(world: World) {
    const issue = await issueOf(world, "Broken", { status: "fix_running" })
    const queued = await queueFixRun(test.db, {
      issueId: issue.id,
      repoId: world.repo.id,
    })
    if (!queued.ok) throw new Error(queued.message)
    return queued.fixRun.id
  }
  const fixState = async (id: string) =>
    (await test.db.fixRun.findUniqueOrThrow({ where: { id } })).state

  it("lets the oldest go first, and shares the places", async () => {
    const world = await setup()
    const early = await issueOf(world)
    await run(world)
    const fixId = await fix(world)
    await test.db.fixRun.update({
      where: { id: fixId },
      data: { createdAt: new Date(Date.now() + 1000) },
    })
    await pass()
    expect((await rowOf(early.id)).state).toBe("running")
    expect(await fixState(fixId)).toBe("queued")

    fixer.set(last(), said(close))
    await pass()
    await pass()
    expect((await rowOf(early.id)).state).toBe("done")
    expect(await fixState(fixId)).toBe("session_running")

    const late = await issueOf(world, "Late")
    await run(world)
    await pass()
    expect((await rowOf(late.id)).state).toBe("queued")
  })

  it("works side by side where the repository has more places", async () => {
    const world = await setup({ parallelFixes: 2 })
    const issue = await issueOf(world)
    await run(world)
    const fixId = await fix(world)
    await pass()
    expect((await rowOf(issue.id)).state).toBe("running")
    expect(await fixState(fixId)).toBe("session_running")
  })

  it("goes to whichever provider comes up", async () => {
    const second = fakeFixer()
    overrides.fixers = { second }
    await test.db.fixerConnection.create({
      data: { id: "second", position: 1 },
    })
    await updateFixer(test.db, "install", { enabled: false })
    const world = await setup()
    const issue = await issueOf(world)
    await run(world)
    await pass()
    expect(second.sessions.size).toBe(1)
    expect(await rowOf(issue.id)).toMatchObject({
      state: "running",
      fixerId: "second",
    })
  })

  it("keeps private work from a provider that may not have it", async () => {
    const second = fakeFixer()
    overrides.fixers = { second }
    await test.db.fixerConnection.create({
      data: { id: "second", position: 1, privateRepos: false },
    })
    await updateFixer(test.db, "install", { enabled: false })
    const world = await setup({ fullName: "acme/seen" })
    forge.repositories.push({
      archived: false,
      fullName: "acme/seen",
      private: false,
    })
    const secret = await issueOf(world, "Secret", { confidential: true })
    const open = await issueOf(world, "Open")
    await run(world)
    await pass()
    expect((await rowOf(secret.id)).state).toBe("queued")
    expect((await rowOf(open.id)).state).toBe("running")
    const { task } = [...second.sessions.values()][0]!.run
    expect(task).not.toContain("Secret")
  })

  it("goes back in line at a usage limit, and costs no try", async () => {
    const world = await setup()
    const issue = await issueOf(world)
    await run(world)
    fixer.limit = "You've hit your session limit · resets 11:50pm (UTC)"
    await pass()
    expect(await rowOf(issue.id)).toMatchObject({
      state: "queued",
      attempts: 0,
    })
    fixer.limit = null
    await pass(26 * 60)
    expect((await rowOf(issue.id)).state).toBe("running")
  })
})

describe("a session that goes wrong", () => {
  async function started(text?: string) {
    const world = await setup()
    const issue = await issueOf(world, text)
    const { runId } = await run(world)
    await pass()
    return { world, issue, runId, first: last() }
  }

  it("is asked once more, then a person decides", async () => {
    const { issue, runId, first } = await started()
    fixer.set(first, said({ kind: "nonsense" }))
    await pass()
    const { messages } = fixer.sessions.get(first)!
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain("KAIDO-VERDICT:")
    // The old answer counts once.
    await pass()
    expect(messages).toHaveLength(1)
    expect((await rowOf(issue.id)).state).toBe("running")

    fixer.set(first, {
      state: "turn_ended",
      lastMessage: {
        text: "I cannot say.",
        at: new Date(now.getTime() + 1000).toISOString(),
      },
    })
    await pass()
    expect((await issueById(issue.id)).status).toBe("waiting_review")
    const verdict = await test.db.verdict.findFirstOrThrow({
      where: { issueId: issue.id },
    })
    expect(JSON.stringify(verdict)).toContain(UNANSWERED)
    expect((await runById(runId)).finishedAt).not.toBeNull()
  })

  it("takes the better answer it gives when asked again", async () => {
    const { issue, first } = await started()
    fixer.set(first, { state: "turn_ended", lastMessage: { text: "Hm." } })
    await pass()
    fixer.set(first, said(close))
    await pass()
    expect((await issueById(issue.id)).status).toBe("closed")
  })

  it("starts anew when the issue changed meanwhile", async () => {
    const { issue, first } = await started()
    await makeReport(test.db, { issueId: issue.id, text: "It is worse now" })
    await test.db.issue.update({
      where: { id: issue.id },
      data: { updatedAt: new Date(now.getTime() + 500), reportCount: 2 },
    })
    fixer.set(first, said(close))
    await pass()
    expect((await issueById(issue.id)).status).toBe("new")
    await pass()
    expect(last()).not.toBe(first)
    expect(fixer.sessions.get(last())!.run.task).toContain("It is worse now")
  })

  it("is ended when a person was faster", async () => {
    const { issue, runId, first } = await started()
    await test.db.issue.update({
      where: { id: issue.id },
      data: { status: "closed", closeReason: "wont_fix" },
    })
    await pass()
    expect((await rowOf(issue.id)).state).toBe("cancelled")
    expect(fixer.sessions.get(first)!.archived).toBe(true)
    expect(await runById(runId)).toMatchObject({ issuesReviewed: 0 })
    expect((await runById(runId)).finishedAt).not.toBeNull()
    expect((await issueById(issue.id)).closeReason).toBe("wont_fix")
  })

  it("is told no when it asks for a permission", async () => {
    const { issue, first } = await started()
    fixer.set(first, {
      state: "blocked",
      permission: { tool: "Bash", id: "p1" },
    } as FixerPoll)
    await pass()
    expect(fixer.sessions.get(first)!.declined).toEqual([
      { message: BY_SESSION.declined, id: "p1" },
    ])
    expect((await rowOf(issue.id)).state).toBe("running")
  })

  it("is tried again when it takes too long, then given up", async () => {
    const { issue, runId } = await started()
    const long = TRIAGE_TIMEOUT_MS / MINUTE + 1
    await pass(long)
    await pass()
    expect(fixer.sessions.size).toBe(2)
    await pass(long)
    expect((await rowOf(issue.id)).state).toBe("failed")
    const over = await runById(runId)
    expect(over.finishedAt).not.toBeNull()
    expect(over.error).toContain(BY_SESSION.tooSlow)
    expect((await issueById(issue.id)).status).toBe("new")
  })

  it("does not start what waits when triage goes back to the model", async () => {
    const world = await setup()
    const issue = await issueOf(world)
    await run(world)
    await test.db.organization.update({
      where: { id: world.org.id },
      data: { triageBy: "api" },
    })
    await pass()
    expect((await rowOf(issue.id)).state).toBe("cancelled")
    expect(fixer.sessions.size).toBe(0)
  })
})

describe("what it needs", () => {
  it("says what is missing", async () => {
    const org = await makeOrg(test.db, { triageBy: "sessions" })
    expect(await triageOff(test.db, org)).toBe(BY_SESSION.noRepo)
    const { org: ready } = await setup()
    expect(await triageOff(test.db, ready)).toBeNull()
    expect(await triageOff(test.db, { ...ready, triageBy: "api" })).not.toBe(
      null,
    )
  })
})

describe("the task", () => {
  it("fits, however long the reports are, and keeps the rules", async () => {
    const world = await setup({}, { rules: "Never close a crash." })
    const issue = await issueOf(world, "long words ".repeat(1500))
    for (let more = 0; more < 25; more++) {
      await makeReport(test.db, {
        issueId: issue.id,
        text: "more words ".repeat(900),
      })
    }
    const looked = (await lookAt(test.db, issue.id, now))!
    const task = triageTask(looked, 20_000)!
    expect(task.length).toBeLessThanOrEqual(20_000)
    expect(task).toContain("Never close a crash.")
    expect(triageTask(looked, Infinity)!.length).toBeGreaterThan(task.length)
    expect(triageTask(looked, 1000)).toBeNull()
  })

  it("leaves out the repositories to read before it does not fit", async () => {
    const world = await setup({}, { rules: "Never close a crash." })
    const issue = await issueOf(world, "The export is empty.")
    const looked = (await lookAt(test.db, issue.id, now))!
    const names = Array.from({ length: 40 }, (_, i) => `acme/library-${i}`)
    const { about } = looked
    const moves = names.map((name, i) => `move-${i}-${name}`)
    const many = {
      ...looked,
      repoIds: [...looked.repoIds, ...moves],
      readNames: names,
      about: (limits?: Parameters<typeof about>[0]) =>
        limits?.reads === false
          ? about(limits)
          : `${about(limits)}\n${names.map((name) => `- ${name}: ${"what it holds ".repeat(12)}`).join("\n")}`,
    }
    expect(triageTask(many, 64_000)).toContain("acme/library-1")
    const task = triageTask(many, 20_000)!
    expect(task.length).toBeLessThanOrEqual(20_000)
    expect(task).not.toContain("acme/library-1")
    expect(task).toContain(looked.repos[0]!.id)
    expect(task).toContain("Never close a crash.")
    expect(task).toContain("The export is empty.")
  })
})

describe("the answer", () => {
  it("is the object after the last mark at the start of a line", () => {
    expect(saidVerdict('KAIDO-VERDICT: {"kind":"close"}')).toEqual({
      given: { kind: "close" },
    })
    expect(
      saidVerdict('Done.\n\n**KAIDO-VERDICT:**\n```json\n{"a":{"b":1}}\n```'),
    ).toEqual({ given: { a: { b: 1 } } })
    expect(saidVerdict("KAIDO-VERDICT: {")).toBeNull()
    expect(saidVerdict('It said KAIDO-VERDICT: {"a":1}')).toBeNull()
    expect(saidVerdict(undefined)).toBeNull()
  })
})
