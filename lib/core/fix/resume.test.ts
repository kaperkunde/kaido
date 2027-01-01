import { fail } from "@kaperkunde/next-kit"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { getFixRun, listFixRuns, stopRun } from "@/lib/core/actions/fix"
import {
  approveSuggestion,
  closeIssue,
  commentToFixer,
  listReviewQueue,
  reopenClosedIssue,
  setVerdict,
} from "@/lib/core/actions/review"
import { resumeHeld } from "@/lib/core/actions/chat"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import type { ForgeCommit } from "@/lib/core/contracts/forge"
import type { VerdictInput } from "@/lib/core/contracts/verdict"
import { issueDetail } from "@/lib/core/issues/detail"
import { reopenIssue } from "@/lib/core/issues/manage"
import { waitingForYou } from "@/lib/core/issues/waiting"
import { fixClaim } from "@/lib/core/pulls/claims"
import { applyDecision } from "@/lib/core/review/execute"
import { createRequest } from "@/lib/core/trust/request"
import type { Prisma } from "@/lib/generated/prisma/client"
import { ABANDON, CHECKS, COMMENTS, RESUME } from "@/lib/strings/fix"
import { TRY_AGAIN } from "@/lib/strings/state"
import { withAsk } from "@/test/ask"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeIssue,
  makeRepo,
  makeReport,
} from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { stopFixRun } from "./control"
import { FAILURES_MAX } from "./failures"
import { pullRequestMerged } from "./hooks"
import { NEEDS_HUMAN_LABEL, RESUME_MAX_MS } from "./machine"
import { queueFixRun } from "./queue"
import { timelineOf } from "./store"
import { tick } from "./tick"

/** A session that waits, for an answer or with its pull request, goes on. */

/** As `Repo.checkMinutes` is by default. */
const CI_TIMEOUT_MS = 60 * 60_000

let test: TestDb
let fakes: ReturnType<typeof useFakes>
let now: Date
let admin: ActionCtx["admin"]

beforeAll(async () => {
  test = await createTestDb()
  admin = await makeAdmin(test.db)
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  fakes = useFakes()
  // Some rows get the real time: what a test does later has to stay before it.
  now = new Date(Date.now() - 60 * 24 * 60 * 60_000)
  await test.db.fixRun.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})

async function pass(minutes = 1) {
  now = new Date(now.getTime() + minutes * 60_000)
  await tick(test.db, now)
}

async function setUp(settings: Partial<Prisma.RepoUncheckedCreateInput> = {}) {
  const app = await makeApp(test.db)
  const repo = await makeRepo(test.db, { appId: app.id, ...settings })
  return { ...(await another({ app, repo })), app, repo }
}

/** One more issue with a queued run in the same repository. */
async function another({
  app,
  repo,
}: {
  app: { id: string; orgId: string }
  repo: { id: string }
}) {
  const issue = await makeIssue(test.db, {
    appId: app.id,
    status: "fix_running",
  })
  await makeReport(test.db, { issueId: issue.id, text: "Export fails" })
  const queued = await queueFixRun(test.db, {
    issueId: issue.id,
    repoId: repo.id,
  })
  if (!queued.ok) throw new Error(queued.message)
  return { issue, id: queued.fixRun.id }
}
type At = Awaited<ReturnType<typeof setUp>>

const read = (id: string) => test.db.fixRun.findUniqueOrThrow({ where: { id } })
const statusOf = async (at: At) =>
  (await test.db.issue.findUniqueOrThrow({ where: { id: at.issue.id } })).status
const events = async (id: string) =>
  timelineOf(await read(id)).map((entry) => entry.event)
const session = async (id: string) =>
  fakes.fixer.sessions.get((await read(id)).sessionId!)!
const ctx = (at: At): ActionCtx => ({
  db: test.db,
  admin,
  orgId: at.app.orgId,
  now: (now = new Date(now.getTime() + 1000)),
})
const comment = (at: At, text: string, saveOnly?: boolean) =>
  executeAction(commentToFixer, ctx(at), {
    number: at.issue.number,
    text,
    saveOnly,
  })
const answer = (at: At, notes?: string) =>
  executeAction(setVerdict, ctx(at), {
    number: at.issue.number,
    decision: { kind: "fix", repoId: at.repo.id },
    notes,
  })

const QUESTION = "Allow the package on npm, in its settings. Then say so."

/** The session ends its turn with these words. */
async function say(id: string, text: string, branch?: string) {
  now = new Date(now.getTime() + 1000)
  fakes.fixer.set((await read(id)).sessionId!, {
    state: "turn_ended",
    branch,
    lastMessage: { text, at: now.toISOString() },
  })
  await pass()
}

/** It pushed a commit to its branch, and says so. */
async function push(at: At, id: string, sha: string, files = ["src/a.ts"]) {
  const branch = "claude/work"
  const key = `${at.repo.fullName}:${branch}`
  fakes.forge.branches.add(key)
  fakes.forge.heads.set(key, sha)
  fakes.forge.diffs.set(key, { files, additions: 1, deletions: 0 })
  await say(id, `Pushed ${sha}.`, branch)
}

async function asked(at: At) {
  await pass()
  await say(at.id, withAsk(`KAIDO-ABANDON: needs_person\n${QUESTION}`))
}

describe("a fixer that needs a person", () => {
  it("pauses, and goes on in its own session with the answer", async () => {
    const at = await setUp()
    await asked(at)
    const paused = await read(at.id)
    expect(paused).toMatchObject({ state: "paused", finishedAt: null })
    expect((await session(at.id)).archived).toBe(false)
    expect(await statusOf(at)).toBe("waiting_review")
    expect((await issueDetail(test.db, at.issue.id)).awaiting).toMatchObject({
      question: true,
      fixerNote: QUESTION,
      askedBy: { repoId: at.repo.id, resumes: true },
    })
    // Counted once, wherever what waits is counted.
    const waits = async () =>
      (await waitingForYou(test.db, at.app.orgId)).length
    const queue = () => executeAction(listReviewQueue, ctx(at), {})
    expect(await waits()).toBe(1)
    expect(await queue()).toMatchObject({
      total: 1,
      items: [{ number: at.issue.number }],
    })
    // It waits as long as it takes.
    await pass(24 * 60)
    expect((await read(at.id)).state).toBe("paused")

    expect(await answer(at, "Allowed, version 2 only.")).toMatchObject({
      ok: true,
      status: "fix_running",
    })
    expect((await read(at.id)).state).toBe("queued")
    expect(await waits()).toBe(0)
    expect(await queue()).toMatchObject({ total: 0, items: [] })
    await pass()
    expect(await read(at.id)).toMatchObject({
      state: "session_running",
      number: paused.number,
      sessionId: paused.sessionId,
      attempts: 1,
      abandonReason: null,
    })
    expect(await test.db.fixRun.count()).toBe(1)
    expect(fakes.fixer.sessions.size).toBe(1)
    const { messages } = await session(at.id)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain("Allowed, version 2 only.")
    expect(messages[0]).toContain("first fetch your branch")
    expect((await events(at.id)).slice(-3)).toEqual([
      ABANDON.asked,
      RESUME.answered(admin.name),
      RESUME.resumed,
    ])

    // What it had said before does not count again.
    await pass()
    expect((await read(at.id)).state).toBe("session_running")
    await push(at, at.id, "one")
    expect((await read(at.id)).state).toBe("pr_open")
  })

  it("takes a comment as the answer, but not one that is only saved", async () => {
    const at = await setUp()
    await asked(at)
    await comment(at, "For later", true)
    expect((await read(at.id)).state).toBe("paused")
    expect(await comment(at, "Done")).toMatchObject({ ok: true })
    expect(await statusOf(at)).toBe("fix_running")
    await pass()
    const { messages } = await session(at.id)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatch(/For later\n\nDone/)
    expect(await test.db.verdict.count({ where: { state: "awaiting_review" } }))
      // Nothing is left waiting on the issue.
      .toBe(0)
  })

  it("asks again after a reply where the issue was opened again since", async () => {
    const at = await setUp()
    await pass()
    const by = { userId: admin.id, name: admin.name }
    const decide = (decision: VerdictInput) =>
      applyDecision(test.db, {
        issueId: at.issue.id,
        source: "human",
        by,
        decision,
        now,
      })
    await decide({ kind: "close", reason: "wont_fix", reasoning: "" })
    expect((await read(at.id)).state).toBe("cancelled")
    now = new Date(now.getTime() + 60_000)
    await reopenIssue(test.db, { issueId: at.issue.id, by, now })
    await decide({ kind: "ask", question: "Which one?", reasoning: "" })
    now = new Date(now.getTime() + 60_000)
    // As a reply leaves it.
    await test.db.issue.update({
      where: { id: at.issue.id },
      data: { status: "open", answeredAt: now },
    })
    await pass()
    expect((await read(at.id)).state).toBe("cancelled")
    expect(await statusOf(at)).toBe("waiting_review")
    // The new yes.
    await answer(at)
    expect((await read(at.id)).state).toBe("queued")
  })

  describe("answered while fixing is off", () => {
    const setRepo = (at: At, data: Prisma.RepoUncheckedUpdateInput) =>
      test.db.repo.update({ where: { id: at.repo.id }, data })
    const awaiting = async (at: At) =>
      (await issueDetail(test.db, at.issue.id)).awaiting
    const off = async (settings?: Partial<Prisma.RepoUncheckedCreateInput>) => {
      const at = await setUp(settings)
      await asked(at)
      await setRepo(at, { fixingEnabled: false })
      return at
    }

    it("keeps the answer, says so, and goes on once it is on again", async () => {
      const at = await off()
      const { sessionId, number } = await read(at.id)
      expect((await awaiting(at))?.askedBy?.answeredFor).toBeNull()
      expect(await comment(at, "Allowed.")).toMatchObject({
        ok: true,
        sentTo: [],
        failed: [],
      })
      await comment(at, "And mind the tests")
      await pass()
      expect((await read(at.id)).state).toBe("paused")
      expect((await awaiting(at))?.askedBy).toMatchObject({
        resumes: true,
        answeredFor: at.repo.fullName,
      })
      const shown = await executeAction(getFixRun, ctx(at), { runId: at.id })
      expect(shown.ok && shown.run).toMatchObject({
        question: "answered",
        outcome: "Answered",
      })
      expect((await events(at.id)).slice(-2)).toEqual([
        ABANDON.asked,
        RESUME.answered(admin.name),
      ])

      await setRepo(at, { fixingEnabled: true })
      await pass()
      await pass()
      expect(await read(at.id)).toMatchObject({
        state: "session_running",
        sessionId,
        number,
      })
      expect(await statusOf(at)).toBe("fix_running")
      expect(await awaiting(at)).toBeNull()
      expect(await test.db.fixRun.count()).toBe(1)
      expect(fakes.fixer.sessions.size).toBe(1)
      const { messages } = await session(at.id)
      expect(messages).toHaveLength(1)
      expect(messages[0]).toMatch(/Allowed\.\n\nAnd mind the tests/)

      // The old answer is none to the next question.
      await say(at.id, withAsk("KAIDO-ABANDON: needs_person\nNow the token."))
      await pass()
      expect((await read(at.id)).state).toBe("paused")
      expect((await awaiting(at))?.askedBy?.answeredFor).toBeNull()
    })

    it("does not go on without an answer, or with one only saved", async () => {
      const at = await off()
      await comment(at, "For later", true)
      await setRepo(at, { fixingEnabled: true })
      await pass()
      expect((await read(at.id)).state).toBe("paused")
      expect(await statusOf(at)).toBe("waiting_review")
    })

    it("forgets the answer when the issue is decided otherwise", async () => {
      const at = await off()
      await comment(at, "Allowed.")
      await executeAction(closeIssue, ctx(at), {
        number: at.issue.number,
        reason: "wont_fix",
      })
      await setRepo(at, { fixingEnabled: true })
      await pass()
      expect((await read(at.id)).state).toBe("cancelled")
      expect((await session(at.id)).messages).toEqual([])
    })

    it.each([
      ["the same", {}, "merge_dev"],
      ["a pull request only", { strategy: "pr", targetBranch: null }, "pr"],
      ["another branch", { targetBranch: "next" }, "pr"],
    ] as const)("lands as %s allows", async (_, change, strategy) => {
      const at = await off({ strategy: "merge_dev", targetBranch: "dev" })
      await comment(at, "Allowed.")
      await setRepo(at, { fixingEnabled: true, ...change })
      await pass()
      expect(await read(at.id)).toMatchObject({
        state: "session_running",
        strategy,
      })
    })
  })

  it("may do what its rules forbid once the team says yes", async () => {
    const at = await setUp({
      strategy: "merge_dev",
      targetBranch: "dev",
      protectedPaths: [".github/**"],
    })
    await asked(at)
    await answer(at, "Yes, you may.")
    await pass()
    const [message] = (await session(at.id)).messages
    expect(message).toContain("Yes, you may.")
    expect(message).toContain("that is the team's permission")
    // Kaido's own look stays: a person merges it.
    await push(at, at.id, "one", [".github/workflows/ci.yml"])
    await pass()
    expect(await read(at.id)).toMatchObject({
      state: "pr_for_human",
      outcome: expect.stringContaining(".github/workflows/ci.yml"),
    })
    expect(fakes.forge.pullRequests).toMatchObject([{ merged: false }])
  })

  it("goes on without words too", async () => {
    const at = await setUp()
    await asked(at)
    await answer(at)
    await pass()
    expect((await session(at.id)).messages[0]).toContain(RESUME.noWords)
  })

  it("answers once, however often it is sent", async () => {
    const at = await setUp()
    await asked(at)
    await answer(at, COMMENTS.goOnWords)
    expect(await answer(at, COMMENTS.goOnWords)).toMatchObject({ ok: true })
    // Before its turn: this one goes along.
    await comment(at, "And mind the tests")
    await pass()
    await pass()
    const { messages } = await session(at.id)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain("And mind the tests")
    expect(messages[0]!.split(COMMENTS.goOnWords)).toHaveLength(2)
    expect(await test.db.fixRun.count()).toBe(1)
  })

  it("asks a second question, answered with the same words", async () => {
    const at = await setUp()
    await asked(at)
    await answer(at, COMMENTS.goOnWords)
    await pass()
    await say(at.id, withAsk("KAIDO-ABANDON: needs_person\nNow the token."))
    expect((await read(at.id)).state).toBe("paused")
    expect(await statusOf(at)).toBe("waiting_review")
    expect((await issueDetail(test.db, at.issue.id)).awaiting).toMatchObject({
      question: true,
      fixerNote: "Now the token.",
    })
    await answer(at, COMMENTS.goOnWords)
    await pass()
    expect((await read(at.id)).state).toBe("session_running")
    const { messages } = await session(at.id)
    expect(messages).toHaveLength(2)
    expect(messages[1]).toContain(COMMENTS.goOnWords)
  })

  it("does not hold the repository, and waits its turn after the answer", async () => {
    const at = await setUp({ parallelFixes: 1 })
    const next = await another(at)
    await asked(at)
    await pass()
    expect((await read(next.id)).state).toBe("session_running")
    await answer(at, "Done")
    await pass()
    expect((await read(at.id)).state).toBe("queued")
    expect((await session(at.id)).messages).toEqual([])
    await stopFixRun(test.db, next.id, "sam", now)
    await pass()
    expect((await read(at.id)).state).toBe("session_running")
  })

  it("pauses with work on its branch, and names it to a new session", async () => {
    const at = await setUp()
    await pass()
    fakes.forge.branches.add(`${at.repo.fullName}:claude/part`)
    await say(
      at.id,
      withAsk(`KAIDO-ABANDON: needs_person\n${QUESTION}`),
      "claude/part",
    )
    expect(await read(at.id)).toMatchObject({
      state: "paused",
      branch: "claude/part",
    })
    expect(fakes.forge.pullRequests).toEqual([])
    const first = (await read(at.id)).sessionId!
    fakes.fixer.set(first, { state: "gone" })
    await answer(at, "Allowed.")
    await pass()
    await pass()
    const run = await read(at.id)
    expect(run).toMatchObject({ state: "session_running", attempts: 1 })
    expect(run.sessionId).not.toBe(first)
    expect(run.taskText).toContain("claude/part")
    expect(run.taskText).toContain(QUESTION)
    expect(run.taskText).toContain("Allowed.")
    expect(await events(at.id)).toContain(RESUME.failed)
  })

  it.each([
    ["refuses the message", async () => void (fakes.fixer.refuseSend = true)],
    ["waited too long", () => pass(RESUME_MAX_MS / 60_000 + 1)],
  ])("starts a new session when the old one %s", async (_what, happen) => {
    const at = await setUp()
    await asked(at)
    const first = (await read(at.id)).sessionId!
    await happen()
    await answer(at, "Allowed.")
    await pass()
    await pass()
    const run = await read(at.id)
    expect(run.state).toBe("session_running")
    expect(run.sessionId).not.toBe(first)
    expect(run.taskText).toContain("Allowed.")
    expect(fakes.fixer.sessions.get(first)!.archived).toBe(true)
  })

  it("starts a new session when the old one does not react", async () => {
    const at = await setUp()
    await asked(at)
    const first = (await read(at.id)).sessionId!
    await answer(at, "Allowed.")
    await pass()
    await pass(5)
    expect((await read(at.id)).sessionId).toBe(first)
    await pass(6)
    await pass()
    const run = await read(at.id)
    expect(run.state).toBe("session_running")
    expect(run.sessionId).not.toBe(first)
  })

  it.each([1, 2])(
    "puts the session away after a crash while it was sent on, attempt %i",
    async (attempts) => {
      const at = await setUp()
      await asked(at)
      await answer(at, "Allowed.")
      const first = (await read(at.id)).sessionId!
      // The message went in, and Kaido stopped before it stored that.
      await fakes.fixer.send(first, "Go on.")
      await test.db.fixRun.update({
        where: { id: at.id },
        data: { state: "starting", attempts },
      })
      await pass()
      await pass()
      const run = await read(at.id)
      expect(run).toMatchObject({ state: "session_running", attempts: 1 })
      expect(run.sessionId).not.toBe(first)
      expect(run.taskText).toContain("Allowed.")
      expect(fakes.fixer.sessions.get(first)).toMatchObject({
        stopped: true,
        archived: true,
      })
      expect(fakes.fixer.sessions.size).toBe(2)
    },
  )

  it("starts no new session before the old one could be put away", async () => {
    const at = await setUp()
    await asked(at)
    await answer(at, "Allowed.")
    const first = (await read(at.id)).sessionId!
    fakes.fixer.refuseSend = true
    const { archive } = fakes.fixer
    fakes.fixer.archive = async () => fail("UNAVAILABLE", "No answer.")
    await pass()
    await pass(5)
    expect(await read(at.id)).toMatchObject({
      state: "starting",
      sessionId: first,
      blockedOn: "No answer.",
    })
    expect(fakes.fixer.sessions.size).toBe(1)
    fakes.fixer.archive = archive
    await pass()
    await pass()
    expect((await read(at.id)).state).toBe("session_running")
    expect(fakes.fixer.sessions.get(first)!.archived).toBe(true)
    expect(fakes.fixer.sessions.size).toBe(2)
  })

  it("waits while the fixer is out of reach", async () => {
    const at = await setUp()
    await asked(at)
    await answer(at, "Done")
    fakes.fixer.down = true
    await pass()
    await pass(60)
    expect((await read(at.id)).state).toBe("queued")
    fakes.fixer.down = false
    await pass()
    expect((await session(at.id)).messages).toHaveLength(1)
  })

  it("ends when the issue is closed", async () => {
    const at = await setUp()
    await asked(at)
    await executeAction(setVerdict, ctx(at), {
      number: at.issue.number,
      decision: { kind: "close", reason: "wont_fix" },
    })
    expect((await read(at.id)).state).toBe("cancelled")
    expect((await session(at.id)).archived).toBe(true)
    expect((await read(at.id)).finishedAt).not.toBeNull()
  })

  it("keeps its question while the issue is on hold", async () => {
    const at = await setUp()
    await asked(at)
    const { number } = at.issue
    await executeAction(setVerdict, ctx(at), {
      number,
      decision: { kind: "hold" },
    })
    await pass(60)
    expect((await read(at.id)).state).toBe("paused")
    await executeAction(resumeHeld, ctx(at), { number })
    expect((await issueDetail(test.db, at.issue.id)).awaiting).toMatchObject({
      askedBy: { resumes: true },
    })
    await answer(at, "Done")
    await pass()
    expect((await read(at.id)).state).toBe("session_running")
    expect((await session(at.id)).messages.at(-1)).toContain("Done")
  })

  it("ends when the issue is closed from outside", async () => {
    const at = await setUp()
    await asked(at)
    await test.db.issue.update({
      where: { id: at.issue.id },
      data: { status: "closed" },
    })
    await comment(at, "Too late")
    await pass()
    expect((await read(at.id)).state).toBe("cancelled")
    expect((await session(at.id)).archived).toBe(true)
    expect((await session(at.id)).messages).toEqual([])
  })

  it("does not go on when the issue closes before its turn", async () => {
    const at = await setUp()
    await asked(at)
    await answer(at, "Done")
    await executeAction(setVerdict, ctx(at), {
      number: at.issue.number,
      decision: { kind: "close", reason: "wont_fix" },
    })
    await pass()
    expect((await read(at.id)).state).toBe("cancelled")
    expect((await session(at.id)).messages).toEqual([])
  })

  it("keeps its session when the reviewer says fix", async () => {
    const at = await setUp()
    await asked(at)
    const decided = await applyDecision(
      test.db,
      {
        issueId: at.issue.id,
        source: "ai",
        decision: { kind: "fix", repoId: at.repo.id, reasoning: "" },
        now,
      },
      { replaceAwaiting: true },
    )
    expect(decided).toMatchObject({ ok: false, code: "CONFLICT" })
    expect((await read(at.id)).state).toBe("paused")
    expect(await test.db.fixRun.count()).toBe(1)
  })

  it("can be cancelled: the issue asks whether to try again", async () => {
    const at = await setUp()
    await asked(at)
    expect(await cancel(at)).toMatchObject({ ok: true })
    expect(await read(at.id)).toMatchObject({ state: "cancelled" })
    expect((await session(at.id)).archived).toBe(true)
    expect(await statusOf(at)).toBe("waiting_review")
    expect((await issueDetail(test.db, at.issue.id)).awaiting).toMatchObject({
      question: false,
      ask: { question: TRY_AGAIN.question, recommended: { action: "fix" } },
    })
    expect(await cancel(at)).toMatchObject({ ok: false, code: "CONFLICT" })
    // Trying again is the same run, in the session that asked.
    await answer(at, "Done")
    await pass()
    expect(await test.db.fixRun.count()).toBe(1)
    expect((await read(at.id)).state).toBe("session_running")
    expect((await session(at.id)).messages.at(-1)).toContain("Done")
  })
})

const cancel = (at: At) => executeAction(stopRun, ctx(at), { runId: at.id })
const close = (at: At, reason: string) =>
  executeAction(closeIssue, ctx(at), { number: at.issue.number, reason })

describe("a fixer that would close the issue", () => {
  const WHY = "Every session is meant to look like this."
  const advise = async (at: At, reason = "wont_fix") =>
    say(
      at.id,
      withAsk(
        `KAIDO-ABANDON: needs_person\nKAIDO-CLOSE: ${reason} ${WHY}\nI read the code.\nBuild it anyway, or close?`,
      ),
    )

  it("says so wherever its question shows, and closes nothing itself", async () => {
    const at = await setUp()
    await pass()
    await advise(at)
    expect(await statusOf(at)).toBe("waiting_review")
    const says = {
      closeAdvice: { reason: "wont_fix", why: WHY },
    }
    const note = "I read the code.\nBuild it anyway, or close?"
    const onIssue = { ...says, fixerNote: note, question: true }
    expect((await issueDetail(test.db, at.issue.id)).awaiting).toMatchObject({
      ...onIssue,
      askedBy: { runId: at.id },
      reasoning: ABANDON.review.advises,
    })
    expect(await executeAction(listReviewQueue, ctx(at), {})).toMatchObject({
      items: [onIssue],
    })
    expect(
      await executeAction(getFixRun, ctx(at), { runId: at.id }),
    ).toMatchObject({ run: { ...says, abandonNote: note } })
  })

  it("is agreed with at once, and the session is put away", async () => {
    const at = await setUp()
    await pass()
    await advise(at, "already_fixed")
    expect(await close(at, "fixed")).toMatchObject({ ok: true })
    expect(
      await test.db.issue.findUniqueOrThrow({ where: { id: at.issue.id } }),
    ).toMatchObject({ status: "closed", closeReason: "fixed" })
    expect(await read(at.id)).toMatchObject({
      state: "cancelled",
      outcome: RESUME.closed,
    })
    expect((await session(at.id)).archived).toBe(true)
    // Undone by reopening.
    await executeAction(reopenClosedIssue, ctx(at), { number: at.issue.number })
    expect(await statusOf(at)).toBe("waiting_review")
  })

  it("can be answered instead", async () => {
    const at = await setUp()
    await pass()
    await advise(at)
    await answer(at, "Build it anyway")
    await pass()
    expect((await session(at.id)).messages[0]).toContain("Build it anyway")
  })

  it("leaves an open pull request to a person when the issue is closed", async () => {
    const at = await setUp({ strategy: "merge_dev", targetBranch: "dev" })
    await pass()
    await push(at, at.id, "one")
    await pass()
    checksAre("one", "failed")
    await pass()
    await pass()
    await advise(at)
    await close(at, "wont_fix")
    expect((await session(at.id)).archived).toBe(true)
    checksAre("one", "passed")
    await pass(5)
    await pass(5)
    expect((await read(at.id)).state).toBe("cancelled")
    expect(fakes.forge.pullRequests).toMatchObject([{ merged: false }])
  })
})

describe("a run that asked before sessions were kept", () => {
  /** As the rows stand: abandoned, and its session archived. */
  async function old(sessionId?: null) {
    const at = await setUp()
    await asked(at)
    const run = await read(at.id)
    const kept = await session(at.id)
    kept.archived = true
    kept.poll = { ...kept.poll, state: "gone" }
    await test.db.fixRun.update({
      where: { id: at.id },
      data: {
        state: "abandoned",
        sessionId,
        outcome: "Waiting for your answer",
        finishedAt: now,
        timeline: [
          ...timelineOf(run).slice(0, -1),
          {
            at: now.toISOString(),
            event: "Abandoned",
            detail: `waiting for your answer: ${QUESTION}`,
          },
        ],
      },
    })
    return at
  }
  it("can be stopped while it still works on a closed issue", async () => {
    const at = await setUp()
    await pass()
    const closed = async () => {
      const one = await executeAction(getFixRun, ctx(at), { runId: at.id })
      return one.ok && one.run.issueClosed
    }
    expect(await closed()).toBe(false)
    await test.db.issue.update({
      where: { id: at.issue.id },
      data: { status: "closed", closeReason: "fixed", closedAt: now },
    })
    expect(await closed()).toBe(true)
    expect(
      await executeAction(stopRun, ctx(at), { runId: at.id }),
    ).toMatchObject({ ok: true })
    expect((await read(at.id)).state).toBe("cancelled")
    expect(
      await test.db.issue.findUniqueOrThrow({ where: { id: at.issue.id } }),
    ).toMatchObject({ status: "closed", closeReason: "fixed" })
  })

  /** Everywhere the run is shown. */
  async function shown(at: At) {
    const list = await executeAction(listFixRuns, ctx(at), {})
    const one = await executeAction(getFixRun, ctx(at), { runId: at.id })
    if (!list.ok || !one.ok) throw new Error("not read")
    const row = list.runs.find((run) => run.id === at.id)!
    return { row, run: one.run, all: JSON.stringify([row, one]) }
  }

  it.each([
    ["the answer", (at: At) => answer(at, "Allowed.")],
    ["a comment", (at: At) => comment(at, "Allowed.")],
  ])(
    "goes on in its session after %s, if that can come back",
    async (_what, reply) => {
      const at = await old()
      const { sessionId, number } = await read(at.id)
      fakes.fixer.allowUnarchive = true
      expect((await issueDetail(test.db, at.issue.id)).awaiting).toMatchObject({
        askedBy: { resumes: true },
      })
      await reply(at)
      await pass()
      expect(await read(at.id)).toMatchObject({
        state: "session_running",
        sessionId,
        number,
        finishedAt: null,
      })
      expect(await test.db.fixRun.count()).toBe(1)
      const kept = await session(at.id)
      expect(kept.archived).toBe(false)
      expect(kept.messages).toHaveLength(1)
      expect(kept.messages[0]).toContain("Allowed.")
      // What it asked before is not taken for its reaction.
      await pass()
      expect((await read(at.id)).state).toBe("session_running")
      await push(at, at.id, "one")
      expect((await read(at.id)).state).toBe("pr_open")
    },
  )

  it("can be cancelled too", async () => {
    const at = await old()
    expect(await cancel(at)).toMatchObject({ ok: true })
    expect((await read(at.id)).state).toBe("cancelled")
    expect(await statusOf(at)).toBe("waiting_review")
  })

  it("else starts a new session, with the question and the answer", async () => {
    const at = await old()
    const first = (await read(at.id)).sessionId
    await answer(at, "Allowed.")
    await pass()
    await pass()
    const run = await read(at.id)
    expect(run.state).toBe("session_running")
    expect(run.sessionId).not.toBe(first)
    expect(run.taskText).toContain(QUESTION)
    expect(run.taskText).toContain("Allowed.")
    expect(await test.db.fixRun.count()).toBe(1)
    expect(
      timelineOf(run).find((entry) => entry.event === RESUME.failed)?.detail,
    ).toContain("trusted device")
  })

  it("is not gone back to once another run came after it", async () => {
    const at = await old(null)
    await answer(at, "Allowed.")
    const later = await test.db.fixRun.findFirstOrThrow({
      where: { issueId: at.issue.id, id: { not: at.id } },
    })
    await test.db.fixRun.update({
      where: { id: at.id },
      data: { sessionId: "session_1" },
    })
    await stopFixRun(test.db, later.id, "Kim", now)
    await answer(at, "Try again.")
    await pass()
    expect((await read(at.id)).state).toBe("abandoned")
    expect(
      await test.db.fixRun.count({ where: { issueId: at.issue.id } }),
    ).toBe(3)
  })

  it("waits until it is answered, and then says so for good", async () => {
    const at = await old(null)
    expect(await shown(at)).toMatchObject({
      row: { question: "waiting" },
      run: { outcome: ABANDON.waiting },
    })

    await answer(at, "Allowed.")
    const later = await test.db.fixRun.findFirstOrThrow({
      where: { issueId: at.issue.id, id: { not: at.id } },
    })
    await pass()
    await push(at, later.id, "one")
    const check = async () => {
      const now = await shown(at)
      expect(now).toMatchObject({
        row: { question: "answered" },
        run: { outcome: "Answered", question: "answered" },
      })
      expect(now.run.timeline.at(-1)).toMatchObject({
        event: ABANDON.asked,
        detail: QUESTION,
      })
      expect(now.all).not.toMatch(/waiting for your answer/i)
    }
    await check()
    await pullRequestMerged(test.db, { repoId: at.repo.id, prNumber: 1 })
    expect(await statusOf(at)).toBe("closed")
    await check()
    expect(await executeAction(listReviewQueue, ctx(at), {})).toMatchObject({
      total: 0,
      items: [],
    })
  })

  it("reads ended when its issue is closed", async () => {
    const at = await old()
    await executeAction(setVerdict, ctx(at), {
      number: at.issue.number,
      decision: { kind: "close", reason: "wont_fix" },
    })
    const now = await shown(at)
    expect(now.row.question).toBe("ended")
    expect(now.all).not.toMatch(/waiting for your answer/i)
  })
})

describe("a comment on a fix with an open pull request", () => {
  async function opened(at: At) {
    await pass()
    await push(at, at.id, "one")
    expect((await read(at.id)).state).toBe("pr_open")
    expect((await session(at.id)).archived).toBe(false)
  }

  it("reaches the session, and its new commits are checked", async () => {
    const at = await setUp()
    await opened(at)
    await comment(at, "Rename the option")
    expect((await read(at.id)).state).toBe("queued")
    await pass()
    expect((await read(at.id)).state).toBe("session_running")
    const { messages } = await session(at.id)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain("Rename the option")
    expect(messages[0]).toContain(RESUME.samePull)

    await push(at, at.id, "two")
    expect(await read(at.id)).toMatchObject({
      state: "pr_open",
      headSha: "two",
      attempts: 1,
    })
    expect((await events(at.id)).at(-1)).toBe(RESUME.rechecked)
    expect(fakes.forge.pullRequests).toHaveLength(1)

    await pullRequestMerged(test.db, { repoId: at.repo.id, prNumber: 1 })
    expect((await read(at.id)).state).toBe("merged")
    expect((await session(at.id)).archived).toBe(true)
  })

  it("marks the pull request when they touch a protected file", async () => {
    const at = await setUp({ protectedPaths: ["infra/**"] })
    await opened(at)
    await comment(at, "And the deployment")
    await pass()
    await push(at, at.id, "two", ["src/a.ts", "infra/main.tf"])
    expect((await read(at.id)).state).toBe("pr_for_human")
    expect(fakes.forge.pullRequests).toHaveLength(1)
    expect(fakes.forge.pullRequests[0]!.labels).toContain(NEEDS_HUMAN_LABEL)
  })

  it("leaves everything as it is when it asks for nothing", async () => {
    const at = await setUp()
    await opened(at)
    await comment(at, "Nice")
    await pass()
    await say(at.id, "KAIDO-ABANDON: already_fixed\nThanks.", "claude/work")
    expect((await read(at.id)).state).toBe("pr_open")
    expect((await events(at.id)).at(-1)).toBe(RESUME.noCommits)
    expect(fakes.forge.pullRequests).toHaveLength(1)
    expect(await statusOf(at)).toBe("fix_running")
  })

  it("may lead to a question, whose answer goes to the same session", async () => {
    const at = await setUp()
    await opened(at)
    await comment(at, "Also publish it")
    await pass()
    await say(at.id, withAsk(`KAIDO-ABANDON: needs_person\n${QUESTION}`))
    expect((await read(at.id)).state).toBe("paused")
    expect(await statusOf(at)).toBe("waiting_review")
    await answer(at, "Allowed.")
    await pass()
    await push(at, at.id, "two")
    expect((await read(at.id)).state).toBe("pr_open")
    expect(fakes.forge.pullRequests).toHaveLength(1)
    expect((await session(at.id)).messages).toHaveLength(2)
  })

  it("keeps the pull request when the session is gone", async () => {
    const at = await setUp()
    await opened(at)
    fakes.fixer.set((await read(at.id)).sessionId!, { state: "gone" })
    await comment(at, "Rename the option")
    await pass()
    const run = await read(at.id)
    expect(run.state).toBe("pr_open")
    expect((await events(at.id)).at(-1)).toBe(RESUME.failed)
    expect(fakes.fixer.sessions.size).toBe(1)
    const { activity } = await issueDetail(test.db, at.issue.id)
    expect(
      activity.find((entry) => entry.type === "fixer_comment")?.fixer,
    ).toEqual({ sentTo: [], failed: [run.number] })
  })

  it("stops the session when its answer to the message is lost", async () => {
    const at = await setUp({ protectedPaths: [".github/**"] })
    await opened(at)
    const next = await another(at)
    const { sessionId } = await read(at.id)
    await comment(at, "Rename the option")
    // It arrives, and is at work before Kaido looks again.
    fakes.fixer.send = async () => {
      const key = `${at.repo.fullName}:claude/work`
      fakes.forge.heads.set(key, "two")
      fakes.forge.diffs.set(key, {
        files: [".github/workflows/ci.yml"],
        additions: 1,
        deletions: 0,
      })
      return fail("UNAVAILABLE", "The fixer did not answer.")
    }
    for (let turn = 0; turn < 4; turn++) await pass()
    expect(await events(at.id)).toContain(RESUME.failed)
    expect(fakes.fixer.sessions.get(sessionId!)).toMatchObject({
      stopped: true,
      archived: true,
    })
    // What it had pushed by then was checked.
    expect(await read(at.id)).toMatchObject({
      state: "pr_for_human",
      outcome: expect.stringContaining(".github/workflows/ci.yml"),
    })
    expect(fakes.forge.pullRequests).toHaveLength(1)
    expect((await read(next.id)).state).toBe("session_running")
  })

  it("starts no second session after a crash while it was sent on", async () => {
    const at = await setUp()
    await opened(at)
    await comment(at, "Rename the option")
    await test.db.fixRun.update({
      where: { id: at.id },
      data: { state: "starting" },
    })
    await pass()
    await pass()
    expect((await read(at.id)).state).toBe("pr_open")
    expect(fakes.fixer.sessions.size).toBe(1)
    expect((await session(at.id)).archived).toBe(true)
    expect(fakes.forge.pullRequests).toHaveLength(1)
  })

  it("opens no other one when it was closed meanwhile", async () => {
    const at = await setUp()
    await opened(at)
    await comment(at, "Rename the option")
    await pass()
    fakes.forge.pullRequests[0]!.state = "closed"
    await push(at, at.id, "two")
    expect((await read(at.id)).state).toBe("cancelled")
    expect(fakes.forge.pullRequests).toHaveLength(1)
  })

  it("is settled by a merge while the session works", async () => {
    const at = await setUp()
    await opened(at)
    await comment(at, "Rename the option")
    await pass()
    await pullRequestMerged(test.db, { repoId: at.repo.id, prNumber: 1 })
    expect((await read(at.id)).state).toBe("merged")
    expect(await statusOf(at)).toBe("closed")
    expect((await session(at.id)).archived).toBe(true)
  })
})

const checksAre = (sha: string, state: "failed" | "passed" | "pending") =>
  fakes.forge.checks.set(sha, [
    { name: "unit", state, url: "https://ci.example/unit" },
  ])

describe("failed checks before Kaido merges", () => {
  const mergeDev = { strategy: "merge_dev" as const, targetBranch: "dev" }

  /** The first commit is up, and its check has failed. */
  async function failedOnce() {
    const at = await setUp(mergeDev)
    await pass()
    await push(at, at.id, "one")
    await pass()
    expect((await read(at.id)).state).toBe("waiting_ci")
    checksAre("one", "failed")
    await pass()
    return at
  }

  it("go back to the session, which repairs them", async () => {
    const at = await failedOnce()
    await pass()
    expect((await read(at.id)).state).toBe("session_running")
    const { messages, archived } = await session(at.id)
    expect(archived).toBe(false)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain(CHECKS.words)
    expect(messages[0]).toMatch(
      /<untrusted-\w+ source="failed checks">\nunit · https:\/\/ci.example\/unit\n/,
    )
    expect(messages[0]).not.toContain(CHECKS.earlier)
    expect(messages[0]).toContain(RESUME.samePull)
    expect(messages[0]).not.toContain(RESUME.noWords)
    expect(await statusOf(at)).toBe("fix_running")

    checksAre("two", "passed")
    await push(at, at.id, "two")
    await pass(1)
    await pass(3)
    expect((await read(at.id)).state).toBe("merged")
    expect(fakes.forge.pullRequests).toMatchObject([
      { base: "dev", merged: true, labels: [] },
    ])
    expect((await session(at.id)).archived).toBe(true)
  })

  /** The session pushed again, and the check failed with these words. */
  async function failsAgain(at: At, sha: string, output: string) {
    checksAre(sha, "failed")
    fails(sha, output)
    await push(at, at.id, sha)
    await pass()
    await pass()
  }
  const stands = (at: At, state: "queued" | "pr_open") =>
    test.db.fixRun.update({ where: { id: at.id }, data: { state } })
  const fails = (sha: string, output: string) => {
    fakes.forge.checks.get(sha)![0]!.suiteId = sha
    fakes.forge.failures.set(sha, { step: "Test", output })
  }

  it("reach a person when the same thing fails twice in a row", async () => {
    const at = await setUp(mergeDev)
    await pass()
    await push(at, at.id, "one")
    await pass()
    checksAre("one", "failed")
    fails("one", "Error: no such table (12 ms)")
    await pass()
    await failsAgain(at, "two", "Error: no such table (40 ms)")
    expect(await read(at.id)).toMatchObject({
      state: "pr_for_human",
      outcome: CHECKS.outcome.same,
      ciState: "failed",
    })
    expect((await session(at.id)).messages).toHaveLength(1)
  })

  it("go back with an emoji right where their text is cut", async () => {
    const at = await setUp(mergeDev)
    await pass()
    await push(at, at.id, "one")
    await pass()
    checksAre("one", "failed")
    fails("one", `${"x".repeat(199)}\u{1F600}`)
    await pass()
    const { messages } = await session(at.id)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain(`${"x".repeat(199)}\n`)
  })

  it("go back while each has another reason, with all that failed before", async () => {
    const at = await setUp(mergeDev)
    await pass()
    await push(at, at.id, "one")
    await pass()
    checksAre("one", "failed")
    fails("one", "Error: reason 1a")
    await pass()
    for (let turn = 2; turn < FAILURES_MAX; turn++) {
      await failsAgain(at, `try-${turn}`, `Error: reason ${turn}a`)
      expect((await read(at.id)).state).not.toBe("pr_for_human")
    }
    await pass()
    const last = (await session(at.id)).messages.at(-1)!
    expect(last).toContain(CHECKS.earlier)
    expect(last).toMatch(/source="earlier failures">\nFailure 1\n/)
    expect(last).toContain("Error: reason 1a")
    expect(last).toMatch(/Tried: Pushed try-2\.\n/)
    expect(last).toMatch(/source="failed checks">\nunit · step: Test/)
    // However they differ, not for ever.
    await failsAgain(at, "last", "Error: reason z")
    expect(await read(at.id)).toMatchObject({
      state: "pr_for_human",
      outcome: CHECKS.outcome.often,
    })
    // What is kept to compare is not for the screens.
    const shown = await executeAction(getFixRun, ctx(at), { runId: at.id })
    expect(JSON.stringify(shown)).not.toContain('"failed":')
    expect(JSON.stringify(shown)).not.toContain('"said":')
  })

  it("may be somebody's to solve, and are merged after the answer", async () => {
    const at = await failedOnce()
    await pass()
    await say(
      at.id,
      withAsk("KAIDO-ABANDON: needs_person\nSet the token in CI."),
    )
    expect(await read(at.id)).toMatchObject({
      state: "paused",
      strategy: "merge_dev",
    })
    await comment(at, "It is there now")
    await pass()
    checksAre("two", "failed")
    await push(at, at.id, "two")
    await pass()
    await pass()
    // The same words as before, but a person changed something since.
    expect((await read(at.id)).state).toBe("session_running")
    checksAre("three", "passed")
    await push(at, at.id, "three")
    await pass()
    await pass(3)
    expect((await read(at.id)).state).toBe("merged")
  })

  it("are not merged once the issue is closed during the repair", async () => {
    const at = await failedOnce()
    await pass()
    await executeAction(closeIssue, ctx(at), {
      number: at.issue.number,
      reason: "wont_fix",
    })
    checksAre("two", "passed")
    await push(at, at.id, "two")
    await pass()
    await pass(5)
    expect(await read(at.id)).toMatchObject({
      state: "cancelled",
      outcome: RESUME.closed,
    })
    expect(fakes.forge.pullRequests.some((pr) => pr.merged)).toBe(false)
  })

  it("wake no session for an issue that closed before its turn", async () => {
    const at = await failedOnce()
    await executeAction(closeIssue, ctx(at), {
      number: at.issue.number,
      reason: "wont_fix",
    })
    const { messages } = await session(at.id)
    const before = messages.length
    await stands(at, "queued")
    await pass()
    expect((await read(at.id)).state).toBe("cancelled")
    expect(messages).toHaveLength(before)
  })

  it("keep everybody else off the branch while it waits its turn", async () => {
    const at = await failedOnce()
    const pull = { number: 1, head: "claude/work" }
    await stands(at, "queued")
    expect(await fixClaim(test.db, at.repo.id, pull)).not.toBeNull()
    await stands(at, "pr_open")
    expect(await fixClaim(test.db, at.repo.id, pull)).toBeNull()
  })

  it("reach a person at once when the session pushes nothing", async () => {
    const at = await failedOnce()
    await pass()
    await say(at.id, "It is not my change.", "claude/work")
    await pass()
    await pass()
    expect((await read(at.id)).state).toBe("pr_for_human")
    expect((await session(at.id)).messages).toHaveLength(1)
  })

  it("reach a person when the session cannot be resumed", async () => {
    const at = await failedOnce()
    fakes.fixer.set((await read(at.id)).sessionId!, { state: "gone" })
    for (let turn = 0; turn < 4; turn++) await pass()
    expect((await read(at.id)).state).toBe("pr_for_human")
    expect(fakes.fixer.sessions.size).toBe(1)
  })

  it("wake nobody when the issue was closed meanwhile", async () => {
    const at = await setUp(mergeDev)
    await pass()
    await push(at, at.id, "one")
    await pass()
    await test.db.issue.update({
      where: { id: at.issue.id },
      data: { status: "closed" },
    })
    checksAre("one", "failed")
    await pass()
    expect((await read(at.id)).state).toBe("cancelled")
    expect((await session(at.id)).messages).toEqual([])
  })

  it("have their whole time again after the session's turn", async () => {
    const at = await failedOnce()
    await pass()
    fakes.fixer.set((await read(at.id)).sessionId!, { state: "working" })
    await pass(CI_TIMEOUT_MS / 60_000 + 5)
    checksAre("two", "pending")
    await push(at, at.id, "two")
    await pass()
    await pass(5)
    expect((await read(at.id)).state).toBe("waiting_ci")
    await pass(CI_TIMEOUT_MS / 60_000)
    expect((await read(at.id)).ciState).toBe("timed out")
  })
})

/** The branch holds this commit now, on top of what was there. */
function commits(
  at: At,
  from: string,
  sha: string,
  change: Partial<ForgeCommit> = {},
) {
  const { fullName } = at.repo
  const commit = {
    sha,
    author: "sam",
    committer: "sam",
    verified: true,
    message: "Half done",
    ...change,
  }
  for (const base of new Set([from, "one", "dev", "main"])) {
    const key = `${fullName}:${base}...${sha}`
    fakes.forge.commits.set(key, [
      ...(fakes.forge.commits.get(`${fullName}:${base}...${from}`) ?? []),
      commit,
    ])
  }
  fakes.forge.heads.set(`${fullName}:claude/work`, sha)
  checksAre(sha, "passed")
}
const isMerged = () => fakes.forge.pullRequests.some((pr) => pr.merged)

describe("commits of somebody else on a branch that Kaido merges", () => {
  const byClaude = { author: "claude", committer: "claude" }

  it.each([true, false])(
    "asks once for signatures and requires a verified replacement (%s)",
    async (signed) => {
      const at = await setUp({ strategy: "merge_dev", targetBranch: "dev" })
      await pass()
      const original = await read(at.id)
      const unsigned = { ...byClaude, verified: false, unsigned: true }
      commits(at, "main", "bad", unsigned)
      await push(at, at.id, "bad")
      await pass()
      expect(await read(at.id)).toMatchObject({
        state: "session_running",
        headSha: null,
        sessionId: original.sessionId,
      })
      expect((await session(at.id)).messages.at(-1)).toContain(CHECKS.sign)
      commits(at, "main", "replacement", signed ? byClaude : unsigned)
      await push(at, at.id, "replacement")
      await pass()
      await pass(5)
      expect(isMerged()).toBe(signed)
      if (!signed)
        expect((await read(at.id)).outcome).toBe(CHECKS.stillUnsigned)
    },
  )

  async function waits() {
    const at = await setUp({ strategy: "merge_dev", targetBranch: "dev" })
    await pass()
    await push(at, at.id, "one")
    await pass()
    checksAre("one", "pending")
    await pass()
    expect((await read(at.id)).state).toBe("waiting_ci")
    return at
  }
  /** The checks failed and the session had nothing to change. */
  async function handed() {
    const at = await waits()
    checksAre("one", "failed")
    await pass()
    await pass()
    await say(at.id, "Not mine.", "claude/work")
    await pass()
    expect(await read(at.id)).toMatchObject({
      state: "pr_for_human",
      strategy: "merge_dev",
      ciState: "failed",
      headSha: "one",
    })
    return at
  }

  it("stay with a person when the session changes nothing after a comment", async () => {
    const at = await handed()
    commits(at, "one", "two")
    await comment(at, "Half done, do not merge yet")
    await pass()
    expect(await events(at.id)).toContain(CHECKS.byOthers)
    await say(at.id, "Nothing to change.", "claude/work")
    await pass(5)
    await pass(5)
    expect(isMerged()).toBe(false)
    expect((await read(at.id)).strategy).toBe("pr")
  })

  it("stay with a person when they come while the session works", async () => {
    const at = await handed()
    await comment(at, "Try once more")
    await pass()
    commits(at, "one", "two")
    commits(at, "two", "three", byClaude)
    await push(at, at.id, "three")
    await pass(5)
    await pass(5)
    expect(isMerged()).toBe(false)
    expect(await read(at.id)).toMatchObject({
      state: "pr_for_human",
      outcome: CHECKS.byOthers,
    })
    // Nor after another comment.
    await comment(at, "And now?")
    await pass()
    await say(at.id, "Nothing to change.", "claude/work")
    await pass(5)
    await pass(5)
    expect(isMerged()).toBe(false)
  })

  it("stay with a person when they come while the checks run", async () => {
    const at = await waits()
    commits(at, "one", "two")
    await pass(5)
    await pass(5)
    expect(isMerged()).toBe(false)
    expect(await read(at.id)).toMatchObject({
      state: "pr_for_human",
      outcome: CHECKS.byOthers,
    })
  })

  it("stay with a person when they come before the first turn ends", async () => {
    const at = await setUp({ strategy: "merge_dev", targetBranch: "dev" })
    await pass()
    commits(at, "main", "one")
    await push(at, at.id, "one")
    await pass(5)
    await pass(5)
    expect(isMerged()).toBe(false)
    expect((await read(at.id)).state).toBe("pr_for_human")
  })

  it("are told from the session's, which need not name it", async () => {
    const at = await handed()
    await comment(at, "Try once more")
    await pass()
    commits(at, "one", "two", { ...byClaude, message: "Fix the export" })
    await push(at, at.id, "two")
    await pass()
    await pass(5)
    expect((await read(at.id)).state).toBe("merged")
  })

  it("are told from another person's session, which is named", async () => {
    const at = await handed()
    await comment(at, "Try once more")
    await pass()
    commits(at, "one", "two", {
      ...byClaude,
      message: "Mine\n\nClaude-Session: https://claude.ai/code/session_other",
    })
    await push(at, at.id, "two")
    await pass(5)
    await pass(5)
    expect(isMerged()).toBe(false)
  })

  it("are told from it too where one branch is too far behind to list", async () => {
    const at = await handed()
    await comment(at, "Try once more")
    await pass()
    commits(at, "one", "two", { ...byClaude, message: "Fix the export" })
    fakes.forge.commits.set(`${at.repo.fullName}:main...two`, null)
    await push(at, at.id, "two")
    await pass()
    await pass(5)
    expect((await read(at.id)).state).toBe("merged")
  })

  it("are told from what a session pushed that then was silent", async () => {
    const at = await handed()
    await comment(at, "Try once more")
    await pass()
    commits(at, "one", "two", { ...byClaude, message: "Fix the export" })
    await pass(6 * 60 + 5)
    await pass()
    await pass(5)
    expect(await events(at.id)).toContain(RESUME.failed)
    expect((await read(at.id)).state).toBe("merged")
  })

  it("are told from what the session pushed before it asked", async () => {
    const at = await waits()
    checksAre("one", "failed")
    await pass()
    await pass()
    commits(at, "one", "two", { ...byClaude, message: "Fix the export" })
    await say(
      at.id,
      withAsk("KAIDO-ABANDON: needs_person\nSet the token in CI."),
      "claude/work",
    )
    expect((await read(at.id)).state).toBe("paused")
    await comment(at, "It is there now")
    await pass()
    await say(at.id, "Then it is done.", "claude/work")
    await pass()
    await pass(5)
    expect((await read(at.id)).state).toBe("merged")
  })
})

describe("conflicts before Kaido merges", () => {
  /** Its first commit is up, and the forge says it clashes with dev. */
  async function clashing(settings: Partial<Prisma.RepoUncheckedCreateInput>) {
    const at = await setUp({
      strategy: "merge_dev",
      targetBranch: "dev",
      ...settings,
    })
    fakes.forge.branches.add(`${at.repo.fullName}:dev`)
    await pass()
    await push(at, at.id, "one")
    mergeable = false
    const get = fakes.forge.getPullRequest
    fakes.forge.getPullRequest = async (...args) => {
      const found = await get(...args)
      if (found.ok) found.pullRequest.mergeable = mergeable
      return found
    }
    await pass()
    await pass()
    return at
  }
  let mergeable: boolean | null

  it("go back to the session, and it is merged after", async () => {
    const at = await clashing({})
    expect((await session(at.id)).messages).toHaveLength(1)
    expect((await session(at.id)).messages[0]).toContain(
      CHECKS.clashWords("dev"),
    )
    mergeable = true
    checksAre("two", "passed")
    await push(at, at.id, "two")
    await pass()
    await pass(3)
    expect((await read(at.id)).state).toBe("merged")
    expect(fakes.forge.pullRequests).toMatchObject([
      { base: "dev", merged: true },
    ])
  })

  it("are not taken for unsolved while the forge still shows the old ones", async () => {
    const at = await clashing({})
    checksAre("two", "passed")
    await push(at, at.id, "two")
    await pass()
    expect((await read(at.id)).state).toBe("waiting_ci")
    mergeable = true
    await pass(3)
    expect((await read(at.id)).state).toBe("merged")
  })

  it("reach a person when they are still there, on the pull request it has", async () => {
    const at = await clashing({})
    await push(at, at.id, "two")
    await pass()
    await pass(3)
    expect(await read(at.id)).toMatchObject({
      state: "pr_for_human",
      ciState: "conflicts",
      outcome: CHECKS.clash("dev"),
      prNumber: 1,
    })
    // Its branch holds what is on dev: never into main.
    expect(fakes.forge.pullRequests.map((pr) => pr.base)).toEqual(["dev"])

    // A comment does not take away that it was to be merged.
    await comment(at, "Take the newer one")
    await pass()
    mergeable = true
    checksAre("three", "passed")
    await push(at, at.id, "three")
    await pass()
    await pass(3)
    expect((await read(at.id)).state).toBe("merged")
  })

  it("go back again when the branch it goes into moved on", async () => {
    const at = await clashing({})
    fakes.forge.heads.set(`${at.repo.fullName}:dev`, "dev-2")
    await push(at, at.id, "two")
    await pass()
    await pass(3)
    await pass()
    const { messages } = await session(at.id)
    expect(messages).toHaveLength(2)
    // Other conflicts than before: no repair of its has failed.
    expect(messages[1]).toContain(CHECKS.earlierOther)
    expect(messages[1]).not.toContain(CHECKS.earlier)
  })

  it("still leave a protected file to a person", async () => {
    const at = await clashing({ protectedPaths: ["infra/**"] })
    mergeable = true
    checksAre("two", "passed")
    const diff = { additions: 1, deletions: 0 }
    const { fullName } = at.repo
    // Seen from main nothing is there: it took back what dev had changed.
    fakes.forge.diffs.set(`${fullName}:dev...claude/work`, {
      ...diff,
      files: ["infra/a.tf"],
    })
    await push(at, at.id, "two", ["src/a.ts"])
    await pass()
    expect(await read(at.id)).toMatchObject({ state: "pr_for_human" })
  })

  it("wait while the forge has not worked it out", async () => {
    const at = await clashing({})
    mergeable = null
    fakes.forge.refuseMerge = true
    checksAre("two", "passed")
    await push(at, at.id, "two")
    await pass()
    await pass(3)
    expect((await read(at.id)).state).toBe("waiting_ci")
    mergeable = true
    fakes.forge.refuseMerge = false
    await pass()
    expect((await read(at.id)).state).toBe("merged")
  })
})

describe("a comment on a pull request that is with a person", () => {
  /** Handed over because it changes a protected file. */
  async function handed(settings: Partial<Prisma.RepoUncheckedCreateInput>) {
    const at = await setUp({ protectedPaths: ["infra/**"], ...settings })
    await pass()
    await push(at, at.id, "one", ["infra/a.tf"])
    await pass()
    expect((await read(at.id)).state).toBe("pr_for_human")
    expect((await session(at.id)).archived).toBe(false)
    expect(await statusOf(at)).toBe("fix_running")
    return at
  }

  it("reaches the session, and a person still merges", async () => {
    const at = await handed({ strategy: "merge_dev", targetBranch: "dev" })
    await comment(at, "Leave infra alone")
    expect(await statusOf(at)).toBe("fix_running")
    await pass()
    expect(await read(at.id)).toMatchObject({
      state: "session_running",
      finishedAt: null,
    })
    expect((await session(at.id)).messages[0]).toContain("Leave infra alone")
    checksAre("two", "passed")
    await push(at, at.id, "two")
    await pass(10)
    expect((await read(at.id)).state).toBe("pr_open")
    expect(fakes.forge.pullRequests).toMatchObject([
      { base: "main", merged: false },
    ])
  })

  it("waits for a person again when it is handed over again", async () => {
    const at = await handed({})
    await comment(at, "Rename the option")
    await pass()
    await push(at, at.id, "two", ["infra/a.tf"])
    await pass()
    expect((await read(at.id)).state).toBe("pr_for_human")
    expect(await statusOf(at)).toBe("fix_running")
    expect((await session(at.id)).messages).toHaveLength(1)
  })

  it("still lets Kaido merge after failed checks", async () => {
    const at = await setUp({ strategy: "merge_dev", targetBranch: "dev" })
    await pass()
    await push(at, at.id, "one")
    await pass()
    checksAre("one", "failed")
    await pass()
    await pass()
    await say(at.id, "Not mine.", "claude/work")
    await pass()
    // Written while nothing listened: it goes in after the hand-over.
    await test.db.fixRun.update({
      where: { id: at.id },
      data: { state: "waiting_ci" },
    })
    await comment(at, "Then skip that part")
    await pass()
    await pass()
    expect((await read(at.id)).state).toBe("session_running")
    expect((await session(at.id)).messages.at(-1)).toContain("skip that part")
    checksAre("two", "passed")
    await push(at, at.id, "two")
    expect(await read(at.id)).toMatchObject({
      state: "waiting_ci",
      strategy: "merge_dev",
      prNumber: 1,
    })
    await pass(3)
    await pass(3)
    expect((await read(at.id)).state).toBe("merged")
    expect(fakes.forge.pullRequests.map((pr) => pr.base)).toEqual([
      "dev",
      "main",
    ])
  })

  it("wakes nobody once it was closed, and its session is put away", async () => {
    const at = await handed({})
    fakes.forge.pullRequests[0]!.state = "closed"
    await comment(at, "Too late")
    await pass()
    expect((await read(at.id)).state).toBe("cancelled")
    expect(await session(at.id)).toMatchObject({ archived: true, messages: [] })
    expect(await statusOf(at)).toBe("waiting_review")
  })

  it("puts the session away when it is closed or merged", async () => {
    const at = await handed({})
    await pass(11)
    expect((await read(at.id)).state).toBe("pr_for_human")
    fakes.forge.pullRequests[0]!.merged = true
    await pass(11)
    expect((await read(at.id)).state).toBe("merged")
    expect((await session(at.id)).archived).toBe(true)
  })

  it("goes on with the same run and pull request after Fix", async () => {
    const at = await handed({})
    expect(await answer(at, "Rename the option")).toMatchObject({ ok: true })
    await pass()
    expect(await test.db.fixRun.count()).toBe(1)
    expect(await read(at.id)).toMatchObject({
      state: "session_running",
      branch: "claude/work",
      prNumber: 1,
    })
    expect((await session(at.id)).messages.at(-1)).toContain("Rename")
  })
})

describe("a trusted run that needs a person", () => {
  async function trustedRun(
    settings: Partial<Prisma.RepoUncheckedCreateInput>,
  ) {
    const app = await makeApp(test.db)
    const repo = await makeRepo(test.db, { appId: app.id, ...settings })
    const created = await createRequest(test.db, {
      orgId: app.orgId,
      app: app.slug,
      text: "Publish the package",
      by: { userId: admin.id, name: admin.name },
      throughMcp: false,
      now,
    })
    if (!created.ok) throw new Error(created.message)
    const issue = await test.db.issue.findFirstOrThrow({
      where: { appId: app.id },
      include: { reports: true },
    })
    const decided = await applyDecision(test.db, {
      issueId: issue.id,
      source: "ai",
      decision: { kind: "hold", reasoning: "" },
      now,
    })
    if (!decided.ok) throw new Error(decided.message)
    const { id } = await test.db.fixRun.findFirstOrThrow({
      where: { issueId: issue.id },
    })
    return { app, repo, issue, id }
  }
  const approve = (at: At, notes: string) =>
    executeAction(approveSuggestion, ctx(at), {
      number: at.issue.number,
      notes,
    })

  it("goes on in its session, still trusted", async () => {
    const at = await trustedRun({})
    await asked(at)
    expect((await approve(at, "Allowed.")).ok).toBe(true)
    await pass()
    expect(await read(at.id)).toMatchObject({
      state: "session_running",
      trustedPerson: `admin:${admin.id}`,
    })
    expect((await session(at.id)).messages[0]).toContain("Allowed.")
    // The workflows that check it stay out of its reach.
    await push(at, at.id, "one", [".github/workflows/ci.yml"])
    expect((await read(at.id)).state).toBe("pr_for_human")
  })

  it("is not merged by Kaido when its trust went while it waited", async () => {
    const at = await trustedRun({ strategy: "merge_dev", targetBranch: "dev" })
    await asked(at)
    await test.db.report.updateMany({
      where: { issueId: at.issue.id },
      data: { repliedAt: now },
    })
    await comment(at, "Allowed.")
    await pass()
    expect((await read(at.id)).strategy).toBe("merge_dev")
    await push(at, at.id, "one")
    expect((await read(at.id)).state).toBe("pr_for_human")
    expect(fakes.forge.calls.map((call) => call.method)).not.toContain(
      "mergePullRequest",
    )
  })
})
