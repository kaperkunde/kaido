import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { getFixRun } from "@/lib/core/actions/fix"
import { commentToFixer, setVerdict } from "@/lib/core/actions/review"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import type { ForgeBranchRun } from "@/lib/core/contracts/forge"
import { waitingForYou } from "@/lib/core/issues/waiting"
import { listMainBranches } from "@/lib/core/main/list"
import { tick as mainTick } from "@/lib/core/main/read"
import { approveReview } from "@/lib/core/review/execute"
import type { Prisma } from "@/lib/generated/prisma/client"
import { ABANDON, CHECKS, OUTSIDE, RETRY } from "@/lib/strings/fix"
import { withAsk } from "@/test/ask"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeGithubApp,
  makeIssue,
  makeRepo,
  makeReport,
} from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { readAsk } from "./ask"
import { stopFixRun } from "./control"
import { OUTSIDE_MARK, readOutside } from "./outside"
import { queueFixRun } from "./queue"
import { timelineOf } from "./store"
import { tick } from "./tick"
import { readWait } from "./wait"

/** Checks that fail for a reason outside the code: run again, and waited for. */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const NOTE = "No free Mac machine at GitHub yet."
const WAITS = `${OUTSIDE_MARK}\n${NOTE}`

let test: TestDb
let fakes: ReturnType<typeof useFakes>
let admin: ActionCtx["admin"]
let now: Date

beforeAll(async () => {
  test = await createTestDb()
  await makeGithubApp(test.db)
  admin = await makeAdmin(test.db)
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  fakes = useFakes()
  // Some rows get the real time: what a test does later has to stay before it.
  now = new Date(Date.now() - 60 * 24 * HOUR)
  await test.db.repo.deleteMany()
  await test.db.issue.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})

/** The scheduler comes round this much later. */
async function pass(ms = MINUTE) {
  now = new Date(now.getTime() + ms)
  await mainTick(test.db, now)
  await tick(test.db, now)
}

const read = (id: string) => test.db.fixRun.findUniqueOrThrow({ where: { id } })
const session = async (id: string) =>
  fakes.fixer.sessions.get((await read(id)).sessionId!)!
const heard = async (id: string) => (await session(id)).messages.at(-1) ?? ""
const events = async (id: string) =>
  timelineOf(await read(id)).map((entry) => entry.event)
const issueOf = async (id: string) =>
  test.db.issue.findUniqueOrThrow({
    where: { id: (await read(id)).issueId },
  })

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

const ctx = (orgId: string): ActionCtx => ({
  db: test.db,
  admin,
  orgId,
  now: (now = new Date(now.getTime() + 1000)),
})

describe("the words", () => {
  it("reads the first line alone, and one sentence", () => {
    expect(readOutside(WAITS)).toBe(NOTE)
    expect(readOutside(`${OUTSIDE_MARK}\nOne\nand two`)).toBe("One and two")
    expect(readOutside(OUTSIDE_MARK)).toBe(OUTSIDE.noReason)
    expect(
      readOutside(`${OUTSIDE_MARK}\n${"x".repeat(900)}`)!.length,
    ).toBeLessThan(210)
    for (const text of [
      undefined,
      `I wait.\n${WAITS}`,
      "KAIDO-WAIT: checks please",
      "KAIDO-WAIT: 12 merged",
    ]) {
      expect(readOutside(text)).toBeNull()
    }
    expect(readWait(WAITS)).toBeNull()
  })
})

describe("a main branch", () => {
  let repo: Awaited<ReturnType<typeof makeRepo>>
  let began: Date
  let runs: ForgeBranchRun[]

  /** A run of the workflow that ended, or began, now. */
  const ran = (
    state: ForgeBranchRun["state"],
    suiteId = "suite",
  ): ForgeBranchRun => ({
    key: "workflow:1",
    name: "release",
    workflow: true,
    state,
    suiteId,
    sha: "a".repeat(40),
    title: "Change",
    pull: 12,
    url: `https://github.test/runs/26`,
    startedAt: began,
    finishedAt: state === "running" ? null : now,
    gone: false,
  })
  const shows = (...given: ForgeBranchRun[]) => {
    runs = given
    fakes.forge.branchRuns.set(`${repo.fullName}:main`, runs)
  }
  const failsWith = (output: string) =>
    fakes.forge.failures.set("suite", { step: "mac: Set up job", output })
  const NO_MACHINE = "The job was not acquired by a runner."

  /** The fix of a failing main branch, with its session at work. */
  async function setUp(
    settings: Partial<Prisma.RepoUncheckedCreateInput> = {},
    fails = () => failsWith(NO_MACHINE),
  ) {
    repo = await makeRepo(test.db, settings)
    await test.db.app.updateMany({ data: { alwaysReviewFixes: true } })
    began = now
    fails()
    shows(ran("failed"))
    await pass()
    await pass(11 * MINUTE)
    const issue = await test.db.issue.findFirstOrThrow()
    const done = await approveReview(test.db, {
      issueId: issue.id,
      by: { userId: admin.id, name: "Sam" },
      now,
    })
    expect(done.ok).toBe(true)
    const { id } = await test.db.fixRun.findFirstOrThrow({
      where: { issueId: issue.id },
    })
    await pass()
    expect((await read(id)).state).toBe("session_running")
    return id
  }
  /** It ran the jobs again, and says that it waits. */
  async function waits(id: string) {
    shows(ran("running"))
    await say(id, WAITS)
    expect((await read(id)).state).toBe("waiting_outside")
  }
  /** The run it started ends in the same way. */
  async function failsAgain() {
    now = new Date(now.getTime() + 1000)
    shows(ran("failed"))
    await pass(3 * MINUTE)
  }

  it("is waited for quietly, and the run says for what", async () => {
    const id = await setUp()
    await waits(id)
    for (let hour = 0; hour < 5; hour++) await pass(HOUR)
    expect(await read(id)).toMatchObject({
      state: "waiting_outside",
      outsideNote: NOTE,
      outsideTries: 1,
    })
    expect((await issueOf(id)).status).toBe("fix_running")
    expect((await waitingForYou(test.db, repo.orgId)).length).toBe(0)
    expect(await session(id)).toMatchObject({ messages: [], archived: false })
    expect(
      await executeAction(getFixRun, ctx(repo.orgId), { runId: id }),
    ).toMatchObject({
      run: { waitsOutside: { note: NOTE, tries: 1 }, question: null },
    })
    const { repositories } = await listMainBranches(test.db, repo.orgId)
    expect(repositories[0]!.checks).toMatchObject([{ fix: "waits" }])
  })

  it("takes no place from another fix, with one at once", async () => {
    const id = await setUp()
    await waits(id)
    const app = await test.db.app.findFirstOrThrow({
      where: { repos: { some: { repoId: repo.id } } },
    })
    const issue = await makeIssue(test.db, {
      appId: app.id,
      status: "fix_running",
    })
    await makeReport(test.db, { issueId: issue.id, text: "Export fails" })
    const other = await queueFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
    })
    if (!other.ok) throw new Error(other.message)
    await pass()
    expect((await read(other.fixRun.id)).state).toBe("session_running")
    expect((await read(id)).state).toBe("waiting_outside")
  })

  it("closes the issue when it passes, and the run ends well", async () => {
    const id = await setUp()
    await waits(id)
    shows(ran("passed"))
    await pass(5 * MINUTE)
    expect(await issueOf(id)).toMatchObject({
      status: "closed",
      closeReason: "fixed",
    })
    expect(await read(id)).toMatchObject({
      state: "passed",
      outcome: OUTSIDE.passes,
    })
    expect((await session(id)).archived).toBe(true)
    expect(await test.db.notification.count()).toBe(0)
  })

  it("goes back for the same reason after 10 minutes, 1 hour, 6 hours", async () => {
    const id = await setUp()
    await waits(id)
    for (const [index, gap] of [
      10 * MINUTE,
      HOUR,
      6 * HOUR,
      6 * HOUR,
    ].entries()) {
      await failsAgain()
      await pass(gap - 6 * MINUTE)
      expect((await read(id)).state).toBe("waiting_outside")
      await pass(4 * MINUTE)
      await pass()
      expect((await read(id)).state).toBe("session_running")
      expect(await heard(id)).toContain(OUTSIDE.words.still)
      expect(await heard(id)).toContain(NO_MACHINE)
      expect((await session(id)).messages).toHaveLength(index + 1)
      await waits(id)
    }
    expect((await read(id)).outsideTries).toBe(5)
    expect(await events(id)).not.toContain(ABANDON.asked)
  })

  it("goes back at once for another reason, quoted", async () => {
    const id = await setUp()
    await waits(id)
    failsWith("TypeError: x is not a function")
    await failsAgain()
    await pass()
    expect((await read(id)).state).toBe("session_running")
    const message = await heard(id)
    expect(message).toContain(OUTSIDE.words.other)
    expect(message).toMatch(
      /<untrusted-(\w+)[^>]*>[^<]*TypeError: x is not a function[^<]*<\/untrusted-\1>/,
    )
  })

  it("does not go back without end when each failure differs", async () => {
    const id = await setUp()
    for (const [index, after] of [1, 2, 3, 4].entries()) {
      await waits(id)
      failsWith(`Broken in way ${"abcd"[index]}`)
      await failsAgain()
      await pass()
      expect((await read(id)).state).toBe(
        after < 4 ? "session_running" : "waiting_outside",
      )
    }
  })

  it("does not take the old failure for a new one", async () => {
    const id = await setUp()
    // The re-run is not shown yet.
    await say(id, WAITS)
    await pass(3 * MINUTE)
    await pass(3 * MINUTE)
    expect((await read(id)).state).toBe("waiting_outside")
  })

  it("asks a person after 3 days, and says what to do", async () => {
    const id = await setUp()
    await waits(id)
    await pass(71 * HOUR)
    expect((await read(id)).state).toBe("waiting_outside")
    await pass(2 * HOUR)
    const run = await read(id)
    expect(run).toMatchObject({
      state: "paused",
      abandonReason: "needs_person",
    })
    expect(run.abandonNote).toContain(NOTE)
    expect(run.abandonNote).toContain("https://github.test/runs/26")
    expect(readAsk(run.abandonNote).ask).toMatchObject(OUTSIDE.ask)
    expect((await issueOf(id)).status).toBe("waiting_review")
    expect((await waitingForYou(test.db, repo.orgId)).length).toBe(1)

    // The answer gives it three more days.
    const { number } = await issueOf(id)
    await executeAction(setVerdict, ctx(repo.orgId), {
      number,
      decision: { kind: "fix", repoId: repo.id },
      notes: "retry",
    })
    await pass()
    expect(await heard(id)).toContain(OUTSIDE.words.asked)
    expect(await heard(id)).toContain(RETRY)
    await waits(id)
    await pass(48 * HOUR)
    expect((await read(id)).state).toBe("waiting_outside")
    expect((await issueOf(id)).status).toBe("fix_running")
  })

  describe("whose machine failed to set up", () => {
    const full = () =>
      fakes.forge.failures.set("suite", {
        step: "mac: Set up job",
        output: "No space left on device",
        setup: true,
      })
    const answer = async (id: string) => {
      await executeAction(setVerdict, ctx(repo.orgId), {
        number: (await issueOf(id)).number,
        decision: { kind: "fix", repoId: repo.id },
        notes: "Run them again",
      })
      await pass()
    }
    /** The wait for the next try is over, and its session is at it. */
    const again = async (id: string) => {
      await failsAgain()
      await pass(HOUR)
      await pass()
      expect((await read(id)).state).toBe("session_running")
      await waits(id)
    }

    it("runs again three times, then a person is asked", async () => {
      const id = await setUp({}, full)
      await waits(id)
      await again(id)
      await again(id)
      expect((await read(id)).outsideTries).toBe(3)
      await failsAgain()
      const run = await read(id)
      expect(run).toMatchObject({
        state: "paused",
        abandonReason: "needs_person",
      })
      expect(readAsk(run.abandonNote).ask).toMatchObject(OUTSIDE.over.setup.ask)
      expect(run.abandonNote).toContain("ran again 3 times")
      expect((await waitingForYou(test.db, repo.orgId)).length).toBe(1)
      await answer(id)
      expect(await heard(id)).toContain(OUTSIDE.words.setup)
      await waits(id)
      expect((await read(id)).outsideTries).toBe(1)
    })

    it("does not run again by itself once somebody cancelled it", async () => {
      const id = await setUp({}, full)
      await waits(id)
      shows({ ...ran("ignored"), cancelled: true })
      await pass(3 * MINUTE)
      const run = await read(id)
      expect(run.state).toBe("paused")
      expect(readAsk(run.abandonNote).ask).toMatchObject(
        OUTSIDE.over.cancelled.ask,
      )
      expect((await session(id)).messages).toEqual([])
      await answer(id)
      expect(await heard(id)).toContain(OUTSIDE.words.cancelled)
      // It runs again: the one that was cancelled counts no more.
      await waits(id)
      await pass(5 * MINUTE)
      expect((await read(id)).state).toBe("waiting_outside")
      shows(ran("passed"))
      await pass(5 * MINUTE)
      expect(await issueOf(id)).toMatchObject({ closeReason: "fixed" })
    })

    it("goes back as any other once it fails in the code", async () => {
      const id = await setUp({}, full)
      await waits(id)
      failsWith("TypeError: x is not a function")
      await failsAgain()
      await pass()
      expect((await read(id)).state).toBe("session_running")
      expect(await heard(id)).toContain(OUTSIDE.words.other)
    })

    it("ends with a newer commit that passes", async () => {
      const id = await setUp({}, full)
      await waits(id)
      const old = { ...ran("ignored"), cancelled: true }
      began = now = new Date(now.getTime() + MINUTE)
      shows({ ...ran("passed", "newer"), sha: "b".repeat(40) }, old)
      await pass(3 * MINUTE)
      expect(await read(id)).toMatchObject({ state: "passed" })
    })

    it("asks the team where GitHub refuses, with one button", async () => {
      const id = await setUp({}, full)
      await say(
        id,
        withAsk("KAIDO-ABANDON: needs_person\nGitHub refused the re-run."),
      )
      expect((await read(id)).state).toBe("paused")
      await pass(3 * HOUR)
      expect((await session(id)).messages).toEqual([])
    })
  })

  it("lets a session that asked before run it again after “retry”", async () => {
    const id = await setUp()
    await say(id, withAsk("KAIDO-ABANDON: needs_person\nRun the job again."))
    expect((await read(id)).state).toBe("paused")
    await executeAction(setVerdict, ctx(repo.orgId), {
      number: (await issueOf(id)).number,
      decision: { kind: "fix", repoId: repo.id },
      notes: "retry",
    })
    await pass()
    const message = await heard(id)
    expect(message).toContain("retry")
    expect(message).toContain(RETRY)
    // Its task was from before, and forbade it.
    expect(message).toContain(OUTSIDE.rules)
    expect(message).toContain(
      `gh api -X POST repos/${repo.fullName}/actions/runs/<run id>/rerun-failed-jobs`,
    )
    await waits(id)
    expect((await issueOf(id)).status).toBe("fix_running")
  })

  it("still asks at once what only a person can do", async () => {
    const id = await setUp()
    await say(
      id,
      withAsk("KAIDO-ABANDON: needs_person\nThe npm key expired. Renew it."),
    )
    expect((await read(id)).state).toBe("paused")
    expect((await issueOf(id)).status).toBe("waiting_review")
  })

  it("hears a comment, and stops when a person cancels", async () => {
    const id = await setUp()
    await waits(id)
    await executeAction(commentToFixer, ctx(repo.orgId), {
      number: (await issueOf(id)).number,
      text: "Use another machine",
    })
    await pass()
    expect(await heard(id)).toContain("Use another machine")
    await waits(id)
    expect((await stopFixRun(test.db, id, "Sam", now)).ok).toBe(true)
    expect((await read(id)).state).toBe("cancelled")
    expect((await issueOf(id)).status).not.toBe("fix_running")
  })

  it("ends when the issue is closed", async () => {
    const id = await setUp()
    await waits(id)
    await test.db.issue.update({
      where: { id: (await read(id)).issueId },
      data: { status: "closed", closedAt: now },
    })
    await pass()
    expect((await read(id)).state).toBe("cancelled")
  })
})

describe("a fix's own pull request", () => {
  const RED = {
    name: "test",
    state: "failed" as const,
    url: "https://x.test/1",
  }
  const GREEN = { ...RED, state: "passed" as const }
  const RUNS = { ...RED, state: "pending" as const }

  const push = (repo: { fullName: string }, sha: string) => {
    const key = `${repo.fullName}:claude/fix`
    fakes.forge.branches.add(key)
    fakes.forge.heads.set(key, sha)
    fakes.forge.diffs.set(key, {
      files: ["src/a.ts"],
      additions: 1,
      deletions: 0,
    })
  }
  const checks = (...given: (typeof RED | typeof GREEN | typeof RUNS)[]) => {
    fakes.forge.checks.set("one", given)
    fakes.forge.checks.set("two", given)
  }

  async function setUp(
    settings: Partial<Prisma.RepoUncheckedCreateInput> = {},
  ) {
    const app = await makeApp(test.db)
    const repo = await makeRepo(test.db, {
      appId: app.id,
      strategy: "merge_dev",
      targetBranch: "dev",
      ...settings,
    })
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
    const { id } = queued.fixRun
    await pass()
    push(repo, "one")
    checks(RED)
    await say(id, "Done", "claude/fix")
    await pass()
    return { id, repo, orgId: app.orgId, number: issue.number }
  }
  it("is merged once what was run again passes", async () => {
    const { id } = await setUp()
    await pass()
    expect(await events(id)).toContain(CHECKS.sentBack)
    expect(await heard(id)).toContain("rerun-failed-jobs")
    checks(RUNS)
    await say(id, WAITS, "claude/fix")
    expect((await read(id)).state).toBe("waiting_outside")
    await pass(4 * MINUTE)
    expect((await read(id)).state).toBe("waiting_outside")
    checks(GREEN)
    await pass(4 * MINUTE)
    for (let index = 0; index < 5; index++) await pass()
    expect((await read(id)).state).toBe("merged")
    expect((await issueOf(id)).status).toBe("closed")
  })

  it("goes back for the same failure later, and for another at once", async () => {
    const { id } = await setUp()
    await pass()
    await say(id, WAITS, "claude/fix")
    await pass(4 * MINUTE)
    expect((await read(id)).state).toBe("waiting_outside")
    await pass(7 * MINUTE)
    await pass()
    expect(await heard(id)).toContain(OUTSIDE.words.still)
    await say(id, WAITS, "claude/fix")
    checks({ ...RED, name: "lint" })
    await pass(4 * MINUTE)
    await pass()
    expect((await read(id)).state).toBe("session_running")
    expect(await heard(id)).toContain(CHECKS.words)
    expect(await heard(id)).toContain("lint")
  })

  it.each([
    ["an answer in words", "Nothing to change."],
    [
      "a question",
      withAsk("KAIDO-ABANDON: needs_person\nSet the token in CI."),
    ],
  ])("counts 3 new days after %s", async (_, words) => {
    const { id } = await setUp({ strategy: "pr", targetBranch: null })
    // Its pull request is open, and somebody asked for something.
    await test.db.fixRun.update({
      where: { id },
      data: {
        state: "session_running",
        outsideSince: new Date(+now - 2 * HOUR),
        outsideAt: new Date(+now - HOUR),
        outsideTries: 2,
      },
    })
    await say(id, words, "claude/fix")
    expect(await read(id)).toMatchObject({
      outsideSince: null,
      outsideTries: 0,
    })
  })

  it("is left for a person to merge where they do", async () => {
    const { id, orgId, number } = await setUp({
      strategy: "pr",
      targetBranch: null,
    })
    expect((await read(id)).state).toBe("pr_open")
    await executeAction(commentToFixer, ctx(orgId), { number, text: "retry" })
    await pass()
    await say(id, WAITS, "claude/fix")
    expect((await read(id)).state).toBe("waiting_outside")
    checks(GREEN)
    await pass(4 * MINUTE)
    expect(await read(id)).toMatchObject({
      state: "pr_open",
      outsideSince: null,
    })
  })

  it("ends when somebody merges it meanwhile", async () => {
    const { id } = await setUp()
    await pass()
    await say(id, WAITS, "claude/fix")
    const { prNumber } = await read(id)
    const pull = fakes.forge.pullRequests.find(
      (row) => row.number === prNumber,
    )!
    pull.merged = true
    pull.state = "closed"
    await pass(4 * MINUTE)
    expect((await read(id)).state).toBe("merged")
  })

  it("judges a new commit as before, whatever the session says", async () => {
    const { id, repo } = await setUp()
    await pass()
    push(repo, "two")
    checks(GREEN)
    await say(id, WAITS, "claude/fix")
    for (let index = 0; index < 5; index++) await pass()
    expect((await read(id)).state).toBe("merged")
  })
})
