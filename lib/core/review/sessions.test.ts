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
  makeAdmin,
  makeApp,
  makeIssue,
  makeOrg,
  makeReport,
  makeRepo,
  makeReporter,
} from "@/test/factories"
import {
  createFakeLlm,
  fakeFixer,
  resetOverrides,
  useFakes,
  useLlmEnv as llmEnv,
} from "@/test/fakes"

import { reviewProgress } from "./progress"
import { lookAt, reviewIssue, reviewsIdle, startReviewRun } from "./run"
import { triageOff } from "./session-queue"
import { saidVerdict, triageTask } from "./session-task"
import { TRIAGE_TIMEOUT_MS } from "./sessions"

/** Triage by sessions, in the fixer's queue. No model is set up unless a test says so. */

const MINUTE = 60_000

let test: TestDb
let fixer: ReturnType<typeof useFakes>["fixer"]
let forge: ReturnType<typeof useFakes>["forge"]
let now: Date
let adminId: string

beforeAll(async () => {
  test = await createTestDb()
  adminId = (await makeAdmin(test.db)).id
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
  await byAdmin(issue.id, text)
  return issue
}

/** An issue that Kaido reported itself: unlike a request, triage may close it. */
async function kaidos({ app }: World, text = "The export fails") {
  const issue = await makeIssue(test.db, {
    appId: app.id,
    reportCount: 1,
    outage: true,
  })
  await makeReport(test.db, { issueId: issue.id, text })
  return issue
}

const byAdmin = (issueId: string, text: string) =>
  makeReport(test.db, { issueId, text, channel: "admin", adminId })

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
    const issue = await kaidos(world)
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
    const issue = await kaidos(world)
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
    const early = await kaidos(world)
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
    const issue = await kaidos(world, text)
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
    await byAdmin(issue.id, "It is worse now")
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

describe("who reads an issue", () => {
  /** An issue that somebody who is not trusted reported. */
  async function strangers({ app }: World, text: string, data = {}) {
    const issue = await makeIssue(test.db, { appId: app.id, reportCount: 1 })
    await makeReport(test.db, { issueId: issue.id, text, ...data })
    return issue
  }
  const sessionsOf = (issueId: string) =>
    test.db.triageSession.count({ where: { issueId } })
  const tasks = () => [...fixer.sessions.values()].map(({ run }) => run.task)

  /** With a model that closes what it is asked about. */
  async function withModel(work: (asked: string[]) => Promise<void>) {
    const llm = await createFakeLlm()
    const restore = llmEnv(llm.baseURL)
    const asked: string[] = []
    llm.setScript((request) => {
      asked.push(JSON.stringify(request))
      return { calls: [{ name: "submit_verdict", args: close }] }
    })
    try {
      await work(asked)
    } finally {
      await reviewsIdle()
      restore()
      await llm.close()
    }
  }

  it.each([
    ["without an address", { trust: "anonymous" as const }, true],
    ["with an address nobody checked", {}, true],
    ["with a verified address", { trust: "verified_email" as const }, true],
    [
      "with a confirmed address that is not on the list",
      { channel: "portal" as const, confirmedAt: new Date() },
      true,
    ],
    [
      "also where fixes ask nobody",
      { trust: "verified_email" as const },
      false,
    ],
  ])("leaves a report %s to the model", async (_, data, askUntrusted) => {
    const world = await setup({}, { askUntrusted })
    const theirs = await strangers(world, "Words of a visitor", data)
    const ours = await issueOf(world, "Words of the team")
    await withModel(async (asked) => {
      expect((await run(world)).queued).toBe(2)
      await reviewsIdle()
      expect((await issueById(theirs.id)).status).toBe("closed")
      expect(asked).toHaveLength(1)
      expect(asked[0]).toContain("Words of a visitor")
    })
    await pass()
    expect(await sessionsOf(theirs.id)).toBe(0)
    expect((await rowOf(ours.id)).state).toBe("running")
    expect(tasks()).toHaveLength(1)
    expect(tasks()[0]).not.toContain("Words of a visitor")
  })

  it("leaves an issue to the model where only one report is trusted", async () => {
    const world = await setup()
    const issue = await issueOf(world, "Words of the team")
    await makeReport(test.db, { issueId: issue.id, text: "Me too" })
    await withModel(async (asked) => {
      expect(await reviewIssue(test.db, { issueId: issue.id })).toMatchObject({
        ok: true,
        kind: "fix",
      })
      expect(asked).toHaveLength(1)
    })
    expect(await sessionsOf(issue.id)).toBe(0)
  })

  it("leaves an issue to the model where somebody else commented", async () => {
    const world = await setup()
    const issue = await issueOf(world)
    await test.db.message.create({
      data: {
        orgId: world.org.id,
        issueId: issue.id,
        from: "forge",
        body: "Me too",
      },
    })
    expect(
      await startReviewRun(test.db, {
        orgId: world.org.id,
        trigger: "manual",
      }),
    ).toMatchObject({ ok: false, message: BY_SESSION.noModel })
    expect(await sessionsOf(issue.id)).toBe(0)
  })

  it("lets it wait for a person without a model", async () => {
    const world = await setup()
    const theirs = await strangers(world, "Words of a visitor")
    expect(await reviewIssue(test.db, { issueId: theirs.id })).toMatchObject({
      ok: false,
      code: "UNAVAILABLE",
      message: BY_SESSION.noModel,
    })
    const start = { orgId: world.org.id, trigger: "arrival" as const }
    await test.db.organization.update({
      where: { id: world.org.id },
      data: { reviewOnArrival: true },
    })
    expect(await startReviewRun(test.db, start)).toMatchObject({ ok: false })
    expect(await test.db.reviewRun.count()).toBe(0)

    const ours = await issueOf(world)
    expect(await startReviewRun(test.db, start)).toMatchObject({
      ok: true,
      queued: 1,
    })
    await pass()
    expect(await sessionsOf(theirs.id)).toBe(0)
    expect((await issueById(theirs.id)).status).toBe("new")
    const progress = await reviewProgress(test.db, world.org.id, now, [
      theirs.id,
      ours.id,
    ])
    expect(progress(theirs)?.state).toBe("off")
    expect(progress(ours)?.state).toBe("running")
  })

  it("lets it wait for a model that has stopped, and trusted ones go on", async () => {
    const world = await setup()
    const theirs = await strangers(world, "Words of a visitor")
    const ours = await issueOf(world)
    const nextLookAt = new Date(now.getTime() + 60 * MINUTE)
    await test.db.modelState.create({
      data: {
        id: "install",
        reason: "outage",
        stopped: "outage",
        since: now,
        nextLookAt,
      },
    })
    try {
      await withModel(async (asked) => {
        const start = { orgId: world.org.id, trigger: "schedule" as const }
        expect(await startReviewRun(test.db, start)).toMatchObject({
          ok: true,
          queued: 1,
        })
        expect(await startReviewRun(test.db, start)).toMatchObject({
          ok: false,
        })
        expect(asked).toHaveLength(0)
      })
    } finally {
      await test.db.modelState.deleteMany()
    }
    expect(await sessionsOf(theirs.id)).toBe(0)
    expect(await sessionsOf(ours.id)).toBe(1)
  })

  it("asks again right before a session starts", async () => {
    const world = await setup()
    const issue = await issueOf(world, "Words of the team")
    await withModel(async (asked) => {
      const { runId } = await run(world)
      await makeReport(test.db, { issueId: issue.id, text: "Me too" })
      await pass()
      await reviewsIdle()
      expect(fixer.sessions.size).toBe(0)
      expect((await rowOf(issue.id)).state).toBe("cancelled")
      expect((await runById(runId)).finishedAt).not.toBeNull()
      expect(asked).toHaveLength(1)
      expect((await issueById(issue.id)).status).toBe("fix_running")
    })
  })

  it("does not start one when somebody joined in and there is no model", async () => {
    const world = await setup()
    const issue = await issueOf(world)
    await run(world)
    await makeReport(test.db, { issueId: issue.id, text: "Me too" })
    await pass()
    await pass()
    expect(fixer.sessions.size).toBe(0)
    expect((await rowOf(issue.id)).state).toBe("cancelled")
    expect((await issueById(issue.id)).status).toBe("new")
  })

  it("starts none anew once somebody joined in", async () => {
    const world = await setup()
    const issue = await issueOf(world)
    await run(world)
    await pass()
    await makeReport(test.db, { issueId: issue.id, text: "Words of a visitor" })
    await test.db.issue.update({
      where: { id: issue.id },
      data: { updatedAt: new Date(now.getTime() + 500) },
    })
    fixer.set(last(), said(close))
    await pass()
    await pass()
    expect(fixer.sessions.size).toBe(1)
    expect((await issueById(issue.id)).status).toBe("new")
  })

  it("never uses another app's repository for it", async () => {
    const world = await setup()
    const bare = await makeApp(test.db, { orgId: world.org.id })
    const theirs = await strangers(
      { ...world, app: bare },
      "Words of a visitor",
    )
    const ours = await issueOf({ ...world, app: bare })
    await run(world)
    await pass()
    expect(await sessionsOf(theirs.id)).toBe(0)
    // What trusted people wrote still finds a place where fixing works.
    expect((await rowOf(ours.id)).repoId).toBe(world.repo.id)
  })

  it("leaves alone one whose app is not chosen yet", async () => {
    const world = await setup()
    const issue = await issueOf(world, "Which app?", { appUndecided: true })
    expect((await run(world)).queued).toBe(0)
    expect(await sessionsOf(issue.id)).toBe(0)
  })

  it("takes a listed person's confirmed report", async () => {
    const world = await setup({}, { askUntrusted: true })
    const email = "listed@example.org"
    await test.db.trustedRequester.create({
      data: {
        orgId: world.org.id,
        email,
        proposedById: adminId,
        proposedByName: "Admin",
        confirmedAt: new Date(Date.now() - MINUTE),
      },
    })
    const reporter = await makeReporter(test.db, {
      appId: world.app.id,
      externalId: `email:${email}`,
    })
    const issue = await strangers(world, "Words of a listed person", {
      channel: "portal",
      reporterId: reporter.id,
      confirmedAt: new Date(),
    })
    await run(world)
    await pass()
    expect((await rowOf(issue.id)).state).toBe("running")
  })

  it("says of other people's issues only their number and status", async () => {
    const world = await setup()
    const theirs = await strangers(world, "Words of a visitor")
    const other = await issueOf(world, "Other words of the team")
    const issue = await issueOf(world, `Like #${theirs.number}`)
    expect(await reviewIssue(test.db, { issueId: issue.id })).toMatchObject({
      queued: true,
    })
    await pass()
    const [task] = tasks()
    expect(task).toContain(`#${theirs.number}: new`)
    expect(task).not.toContain("Words of a visitor")
    expect(task).toContain(`#${other.number}: new`)
    expect(task).toContain("Other words of the team")
    // The model is shown them all.
    const looked = (await lookAt(test.db, issue.id, now))!
    expect(looked.about()).toContain("Words of a visitor")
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
