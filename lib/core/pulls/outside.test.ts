import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { outsideRules } from "@/lib/core/fix/outside"
import { timelineOf } from "@/lib/core/fix/store"
import { LIMIT, OUTSIDE } from "@/lib/strings/fix"
import { PULL_RUN } from "@/lib/strings/pulls"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeFixRun, makeIssue } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { mcpCall } from "@/test/mcp"
import { ciCheck, pullBench } from "@/test/pulls"

import { startPullCare } from "./care"
import { cancelMerge, requestMerge } from "./merge"
import { failuresOf } from "./failures"
import { stopPullRun } from "./stop"

let test: TestDb
let fakes: ReturnType<typeof useFakes>
const bench = pullBench(
  () => test,
  () => fakes,
)

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  fakes = useFakes()
  bench.reset()
  await test.db.organization.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})

type Repo = Awaited<ReturnType<typeof bench.repo>>

const HEAD = "sha:topic-1"
const NOTE = "No machine was free to run the tests."
const WAITS = `KAIDO-WAIT: checks\n${NOTE}`

const merges = () => bench.calls("mergePullRequest")
const session = (at = 0) => bench.sessions()[at]!
const heard = () => session().messages.at(-1) ?? ""

/** The checks on the head, as they are from now on. */
const checks = (...rows: ReturnType<typeof ciCheck>[]) =>
  fakes.forge.checks.set(HEAD, rows)

const press = (repo: Repo) =>
  requestMerge(test.db, {
    orgId: repo.orgId,
    repoId: repo.id,
    number: 1,
    head: HEAD,
    base: "main",
    fix: true,
    acceptNoChecks: false,
    by: "Kim",
    mcp: false,
    now: bench.now(),
  })

/** The session ends its turn with these words. */
const says = (text: string, more: { branch?: string } = {}) =>
  fakes.fixer.set("session_1", {
    state: "turn_ended",
    lastMessage: { text, at: new Date(+bench.now() + 1000).toISOString() },
    ...more,
  })

/** Red, pressed or taken up by the rule, and its session waits. */
async function waits({ pressed = true } = {}) {
  const repo = await bench.repo()
  bench.open(repo.fullName, 1)
  if (pressed) await press(repo)
  else {
    await startPullCare(test.db, {
      orgId: repo.orgId,
      trigger: "schedule",
      now: bench.now(),
    })
  }
  await bench.pass()
  expect(session().run.task).toContain("rerun-failed-jobs")
  says(WAITS)
  await bench.pass()
  return repo
}

describe("a pull request whose checks fail for a reason outside the code", () => {
  it("has its session run cancelled ones again, not a commit of Kaido's", async () => {
    const repo = await waits()
    checks({ ...ciCheck("pending"), cancelled: true, stopped: true })
    const before = session().messages.length
    for (let i = 0; i < 5; i++) await bench.pass(4)
    expect(bench.calls("pushEmpty")).toEqual([])
    expect(session().messages).toHaveLength(before + 1)
    expect((await bench.run(repo.id)).state).toBe("running")
  })

  it("waits without asking or holding a place, and merges once green", async () => {
    const repo = await waits()
    const run = await bench.run(repo.id)
    expect(run).toMatchObject({
      state: "checking",
      merge: true,
      blockedOn: null,
      outsideNote: NOTE,
      outsideTries: 1,
    })
    expect(session().archived).toBe(false)
    // Another one takes the place.
    bench.open(repo.fullName, 2)
    await requestMerge(test.db, {
      orgId: repo.orgId,
      repoId: repo.id,
      number: 2,
      head: "sha:topic-2",
      base: "main",
      fix: true,
      acceptNoChecks: false,
      by: "Kim",
      mcp: false,
      now: bench.now(),
    })
    await bench.pass()
    expect((await bench.run(repo.id, 2)).state).toBe("running")

    // Longer than checks may take otherwise.
    checks(ciCheck("pending"))
    await bench.pass(5)
    await bench.pass(90)
    expect((await bench.run(repo.id)).state).toBe("checking")
    expect(merges()).toEqual([])
    checks(ciCheck("passed"))
    await bench.pass(4)
    expect((await bench.run(repo.id)).state).toBe("merged")
    expect(merges()).toMatchObject([{ args: [1, HEAD, {}] }])
    expect(session().messages).toEqual([])
    expect(session().archived).toBe(true)
  })

  it("is told to run no job again that releases or deploys", () => {
    const rules = outsideRules("acme/web")
    expect(rules).toContain("only jobs that check or test")
    expect(rules).toMatch(/releases, publishes or deploys/)
    expect(rules).toContain("has to say yes to that first, for this one run")
    expect(rules).toContain("Never ask whether somebody has started it")
  })

  it("merges nothing that nobody pressed for", async () => {
    const repo = await waits({ pressed: false })
    expect((await bench.run(repo.id)).state).toBe("checking")
    checks(ciCheck("passed"))
    await bench.pass(4)
    expect((await bench.run(repo.id)).state).toBe("passed")
    expect(merges()).toEqual([])
  })

  it("goes back for the same failure later each time, which is no failed try", async () => {
    const repo = await waits()
    await bench.pass(4)
    expect((await bench.run(repo.id)).state).toBe("checking")
    for (const [at, gap] of [10, 60, 360, 360].entries()) {
      await bench.pass(gap - 5)
      expect(session().messages).toHaveLength(at)
      await bench.pass(6)
      await bench.pass()
      expect((await bench.run(repo.id)).state).toBe("running")
      expect(session().messages).toHaveLength(at + 1)
      expect(heard()).toContain(OUTSIDE.words.still)
      expect(heard()).toContain("rerun-failed-jobs")
      expect(heard()).not.toContain(LIMIT.words)
      // What failed is only quoted.
      expect(heard()).toMatch(
        /<(untrusted-\w+) source="failed checks">[^<]*test[^<]*<\/\1>/,
      )
      says(WAITS)
      await bench.pass()
      expect((await bench.run(repo.id)).state).toBe("checking")
    }
    expect(bench.sessions()).toHaveLength(1)
    const run = await bench.run(repo.id)
    expect(run.outsideTries).toBe(5)
    expect(failuresOf(run)).toHaveLength(1)
    expect(failuresOf(run)[0]!.tried).toBeNull()
  })

  it("goes back at once for another failure, and takes the fix", async () => {
    const repo = await waits()
    checks(ciCheck("failed", "lint"), ciCheck("pending"))
    await bench.pass(4)
    // The others are not done.
    expect((await bench.run(repo.id)).state).toBe("checking")
    checks(ciCheck("failed", "lint"), ciCheck("passed"))
    await bench.pass(4)
    await bench.pass()
    expect(heard()).toContain(OUTSIDE.words.other)
    expect(heard()).toContain("lint")
    const { branch } = await bench.push(repo.id, {
      checks: [ciCheck("passed", "lint"), ciCheck("passed")],
    })
    says("Fixed the lint error.", { branch })
    await bench.pass()
    const run = await bench.run(repo.id)
    expect(run).toMatchObject({
      state: "checking",
      outsideSince: null,
      outsideAt: null,
      outsideTries: 0,
      failureKey: null,
    })
    await bench.pass(4)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("goes back at once for a conflict", async () => {
    const repo = await waits()
    fakes.forge.openPulls.get(`${repo.fullName}#1`)!.mergeable = false
    await bench.pass(4)
    await bench.pass()
    expect(heard()).toContain(OUTSIDE.words.other)
    expect(heard()).toContain(PULL_RUN.conflictsWith("main"))
  })

  it("does not count what Renovate says of an update's age", async () => {
    const age = ciCheck("pending", "renovate/stability-days")
    const repo = await waits()
    checks(ciCheck("failed"), age)
    await bench.pass(11)
    await bench.pass()
    expect(heard()).toContain(OUTSIDE.words.still)
    says(WAITS)
    await bench.pass()
    checks(ciCheck("passed"), age)
    await bench.pass(90)
    // The checks are in. What is left is waited for as without a failure.
    expect(await bench.run(repo.id)).toMatchObject({
      state: "checking",
      outsideAt: null,
    })
    expect(merges()).toEqual([])
    checks(ciCheck("passed"), { ...age, state: "passed" })
    await bench.pass(4)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("stops where the session then leaves it to a person", async () => {
    const repo = await waits()
    await bench.pass(11)
    await bench.pass()
    says("KAIDO-LEFT: This change is not worth it.")
    await bench.pass()
    expect((await bench.run(repo.id)).state).toBe("stopped")
    checks(ciCheck("passed"))
    await bench.pass(11)
    expect(merges()).toEqual([])
  })

  it("asks after 3 days, and still merges once green", async () => {
    const repo = await waits()
    checks(ciCheck("pending"))
    await bench.pass(3 * 24 * 60 + 1)
    const run = await bench.run(repo.id)
    expect(run).toMatchObject({ state: "checking", merge: true })
    expect(run.outsideAt).toBeNull()
    expect(run.blockedOn).toContain(NOTE)
    expect(run.blockedOn).toContain(PULL_RUN.outsideMerge)
    expect(session().archived).toBe(true)
    checks(ciCheck("passed"))
    await bench.pass(11)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("ends after 3 days where nobody pressed Merge", async () => {
    const repo = await waits({ pressed: false })
    checks(ciCheck("pending"))
    await bench.pass(3 * 24 * 60 + 1)
    const run = await bench.run(repo.id)
    expect(run.state).toBe("stopped")
    expect(run.outcome).toContain(PULL_RUN.outsideAlone)
  })

  it("judges a pushed commit, whatever the session says it waits for", async () => {
    const repo = await bench.repo()
    bench.open(repo.fullName, 1)
    await press(repo)
    await bench.pass()
    await bench.push(repo.id, { said: WAITS })
    await bench.pass()
    expect((await bench.run(repo.id)).outsideAt).toBeNull()
    await bench.pass(4)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("starts a new session where the old one is lost, and still knows", async () => {
    const repo = await waits()
    fakes.fixer.sessions.get("session_1")!.poll = { state: "gone" }
    await bench.pass(11)
    await bench.pass()
    await bench.pass()
    expect(bench.sessions()).toHaveLength(2)
    expect(await bench.run(repo.id)).toMatchObject({
      state: "running",
      sessionId: "session_2",
      outsideTries: 1,
    })
  })

  it("can be cancelled or stopped, with its session", async () => {
    const repo = await waits()
    const { id } = await bench.run(repo.id)
    const input = { orgId: repo.orgId, by: "Kim", mcp: false }
    const now = bench.now()
    await cancelMerge(test.db, { ...input, runId: id, now })
    expect((await bench.run(repo.id)).state).toBe("cancelled")
    expect(session()).toMatchObject({ stopped: true, archived: true })
  })

  it("can be stopped where nobody pressed Merge", async () => {
    const repo = await waits({ pressed: false })
    const { id } = await bench.run(repo.id)
    expect(
      await stopPullRun(test.db, id, repo.orgId, "Kim", bench.now()),
    ).toEqual({ ok: true })
    expect(session()).toMatchObject({ stopped: true, archived: true })
  })

  it("leaves the wait to a fix run that takes the branch", async () => {
    const repo = await waits()
    const link = await test.db.appRepo.findFirstOrThrow({
      where: { repoId: repo.id },
    })
    const issue = await makeIssue(test.db, {
      appId: link.appId,
      status: "fix_running",
    })
    await makeFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
      state: "paused",
      abandonReason: "needs_person",
      strategy: "pr",
      prNumber: 1,
      branch: "topic-1",
    })
    await bench.pass(4)
    expect(await bench.run(repo.id)).toMatchObject({
      state: "checking",
      outsideAt: null,
    })
    expect((await bench.run(repo.id)).heldById).not.toBeNull()
    expect(session().archived).toBe(true)
  })

  it("gives up the wait where fixing was turned off", async () => {
    const repo = await waits()
    await test.db.repo.update({
      where: { id: repo.id },
      data: { fixingEnabled: false },
    })
    await bench.pass(12)
    const run = await bench.run(repo.id)
    expect(run.state).toBe("stopped")
    expect(run.outcome).toContain(PULL_RUN.stillRed)
  })

  it("says over MCP what it waits for", async () => {
    const repo = await waits()
    const run = await bench.run(repo.id)
    expect(timelineOf(run).at(-1)).toMatchObject({
      event: OUTSIDE.waits,
      detail: NOTE,
    })
    const caller = { db: test.db, admin: await makeAdmin(test.db) }
    const got = await mcpCall(caller, "get_pull_run", { runId: run.id })
    expect(got.structuredContent).toMatchObject({
      run: {
        state: "checking",
        blockedOn: null,
        waitsOutside: { note: NOTE, tries: 1 },
      },
    })
  })
})
