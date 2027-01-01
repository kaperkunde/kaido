import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { FixerPoll } from "@/lib/core/contracts/fixer"
import { overrides } from "@/lib/core/overrides"
import { LEFT } from "@/lib/strings/fix"
import { FIXERS } from "@/lib/strings/fixers"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApp, makeIssue, makeRepo, makeReport } from "@/test/factories"
import { fakeFixer, resetOverrides, useFakes } from "@/test/fakes"
import { pullBench } from "@/test/pulls"

import { addFixerComment } from "./comments"
import { retryFixRun } from "./control"
import { requestMerge } from "@/lib/core/pulls/merge"
import { chooseHow } from "./providers"
import { queueFixRun } from "./queue"
import { timelineOf } from "./store"
import { tick } from "./tick"

/** A session whose provider cannot tell any more how its turn ends. */

const MINUTE = 60_000
const NOTE = "KAIDO-NOTE\nChecked: with a test.\nCause: a typo."

let test: TestDb
let fakes: ReturnType<typeof useFakes>
let first: ReturnType<typeof fakeFixer>
let second: ReturnType<typeof fakeFixer>
let now: Date

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  fakes = useFakes()
  first = fakes.fixer
  second = fakeFixer()
  overrides.fixers = { second }
  for (const [fixer, name] of [
    [first, "First"],
    [second, "Second"],
  ] as const) {
    fixer.about = { name }
    fixer.plan = {
      extra: false,
      windows: [{ usedPercent: 20, resetsAt: null, shared: true }],
    }
  }
  // Trying again goes by the real clock.
  now = new Date()
  await test.db.organization.deleteMany()
  await test.db.leftSession.deleteMany()
  await test.db.fixerConnection.deleteMany()
  await test.db.installSettings.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
  await test.db.fixerConnection.create({ data: { id: "second", position: 1 } })
  await chooseHow(test.db, { choice: "order", order: ["install", "second"] })
})

const alone = () =>
  test.db.fixerConnection.update({
    where: { id: "second" },
    data: { enabled: false },
  })

async function pass(minutes = 1) {
  now = new Date(now.getTime() + minutes * MINUTE)
  await tick(test.db, now)
}

/** A run whose first session is at work at the first provider. */
async function atWork() {
  const app = await makeApp(test.db)
  const repo = await makeRepo(test.db, { appId: app.id })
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
  await pass()
  const { id } = queued.fixRun
  const read = () => test.db.fixRun.findUniqueOrThrow({ where: { id } })
  return {
    id,
    read,
    events: async () => timelineOf(await read()).map(({ event }) => event),
    /** There is work on this branch. */
    pushed(branch: string) {
      const at = `${repo.fullName}:${branch}`
      fakes.forge.branches.add(at)
      fakes.forge.diffs.set(at, {
        files: ["src/export.ts"],
        additions: 1,
        deletions: 1,
      })
    },
  }
}

const unknown = (more: Partial<FixerPoll> = {}): FixerPoll => ({
  state: "unknown",
  unsure: { branch: "codex/session_1" },
  ...more,
})

describe("a fix whose session is lost", () => {
  it("goes on at another provider within minutes, from what was pushed", async () => {
    const run = await atWork()
    run.pushed("codex/session_1")
    first.set("session_1", unknown())
    await pass()
    await pass(9)
    // It may be found again: no second session beside it until then.
    expect(await run.read()).toMatchObject({
      state: "session_running",
      sessionId: "session_1",
      fixerId: "install",
    })
    expect(second.sessions.size).toBe(0)
    await pass()
    await pass()
    expect(await run.read()).toMatchObject({
      state: "session_running",
      fixerId: "second",
    })
    expect(first.sessions.get("session_1")).toMatchObject({
      stopped: true,
      archived: true,
    })
    expect(second.sessions.get("session_1")!.run.task).toContain(
      "It pushed work to the branch `codex/session_1`, which may be incomplete.",
    )
    expect(await run.events()).toEqual(
      expect.arrayContaining([FIXERS.turnUnsure, FIXERS.goesElsewhere]),
    )
    // Half a fix is not delivered.
    expect(fakes.forge.pullRequests).toHaveLength(0)
  })

  it("names no branch where nothing was pushed", async () => {
    const run = await atWork()
    first.set("session_1", unknown())
    await pass()
    await pass(10)
    await pass()
    expect((await run.read()).fixerId).toBe("second")
    expect(second.sessions.get("session_1")!.run.task).not.toContain("codex/")
  })

  it("is left alone when it is found again, and counts anew after that", async () => {
    const run = await atWork()
    first.set("session_1", unknown())
    await pass()
    await pass(5)
    first.set("session_1", { state: "working" })
    await pass(30)
    expect((await run.events()).at(-1)).toBe(FIXERS.turnFound)
    first.set("session_1", unknown())
    await pass()
    await pass(9)
    expect(await run.read()).toMatchObject({
      state: "session_running",
      sessionId: "session_1",
    })
    expect(first.sessions.get("session_1")!.stopped).toBe(false)
  })

  it("has finished where its last words say so", async () => {
    const run = await atWork()
    run.pushed("codex/session_1")
    first.set(
      "session_1",
      unknown({ lastMessage: { text: NOTE, at: now.toISOString() } }),
    )
    await pass()
    await pass(10)
    await pass()
    expect(await run.read()).toMatchObject({
      state: "pr_open",
      branch: "codex/session_1",
    })
    expect(second.sessions.size).toBe(0)
  })

  it("gets one more where there is no other provider, then a person", async () => {
    await alone()
    const run = await atWork()
    run.pushed("codex/session_1")
    first.set("session_1", unknown())
    await pass()
    await pass(10)
    await pass()
    expect(await run.read()).toMatchObject({
      state: "session_running",
      sessionId: "session_2",
    })
    // The second one pushes nothing: what the first one left is still named.
    first.set("session_2", unknown({ unsure: { branch: "codex/session_2" } }))
    await pass()
    await pass(10)
    await pass()
    expect(await run.read()).toMatchObject({
      state: "failed",
      branch: "codex/session_1",
      error: `First ended 2 sessions without a result. ${FIXERS.turnLost}`,
    })
    expect(first.sessions.size).toBe(2)
  })

  it("leaves the provider a person named as well", async () => {
    await alone()
    const run = await atWork()
    first.set("session_1", { state: "working" })
    await pass(6 * 60 + 5)
    expect((await run.read()).state).toBe("failed")
    await test.db.fixerConnection.update({
      where: { id: "second" },
      data: { enabled: true },
    })
    const again = await retryFixRun(test.db, run.id, "Ana", "second")
    expect(again.ok).toBe(true)
    await pass()
    expect((await run.read()).fixerId).toBe("second")
    second.set("session_1", unknown())
    await pass()
    await pass(10)
    await pass()
    expect((await run.read()).fixerId).toBe("install")
  })

  it("keeps its pull request, and no other session starts", async () => {
    const run = await atWork()
    run.pushed("codex/session_1")
    await test.db.fixRun.update({
      where: { id: run.id },
      data: { prNumber: 7, branch: "codex/session_1" },
    })
    first.set("session_1", unknown())
    await pass()
    await pass(10)
    expect(first.sessions.get("session_1")!.stopped).toBe(true)
    await pass()
    expect(await run.read()).toMatchObject({
      prNumber: 7,
      sessionId: "session_1",
    })
    expect(first.sessions.size + second.sessions.size).toBe(1)
  })
})

describe("a fix that runs too long", () => {
  it("goes on at another provider, from what was pushed", async () => {
    const run = await atWork()
    run.pushed("claude/half")
    first.set("session_1", { state: "working", branch: "claude/half" })
    await pass(6 * 60 + 5)
    await pass()
    expect(await run.read()).toMatchObject({
      state: "session_running",
      fixerId: "second",
    })
    expect(first.sessions.get("session_1")).toMatchObject({
      stopped: true,
      archived: true,
    })
    expect(second.sessions.get("session_1")!.run.task).toContain(
      "`claude/half`",
    )
  })
})

describe("where a stop does not end the turn", () => {
  const comment = (issueId: string) =>
    addFixerComment(test.db, {
      issueId,
      body: "Use the old API",
      by: { userId: null, name: "Ana" },
      now: (now = new Date(now.getTime() + 1000)),
    })

  /** It takes no message. Returns what lets it take one again. */
  function busy() {
    const { send } = first
    first.send = async () =>
      ({ ok: false, code: "CONFLICT", message: "Session is busy." }) as never
    return () => (first.send = send)
  }

  it("waits for a session that ran too long before another starts", async () => {
    first.oneTurn = true
    const run = await atWork()
    await pass(6 * 60 + 5)
    await pass()
    expect(await run.read()).toMatchObject({
      state: "starting",
      sessionId: null,
      error: LEFT.tooLong,
      blockedOn: LEFT.waits,
    })
    expect(second.sessions.size).toBe(0)
    first.set("session_1", { state: "turn_ended" })
    await pass()
    expect(await run.read()).toMatchObject({
      state: "session_running",
      fixerId: "second",
      blockedOn: null,
    })
  })

  it("waits for no session that is lost, but keeps trying to stop it", async () => {
    first.oneTurn = true
    const run = await atWork()
    const { issueId } = await run.read()
    await comment(issueId)
    busy()
    first.set("session_1", unknown())
    await pass()
    await pass(10)
    await pass()
    expect(await run.read()).toMatchObject({
      state: "session_running",
      fixerId: "second",
    })
    expect(first.sessions.get("session_1")!.messages).toEqual([])
    expect(second.sessions.get("session_1")!.run.task).toContain(
      "Use the old API",
    )
    expect(await test.db.leftSession.count()).toBe(1)
  })

  it("judges what a lost one finished where it takes no comment", async () => {
    first.oneTurn = true
    const run = await atWork()
    run.pushed("codex/session_1")
    const { issueId } = await run.read()
    await comment(issueId)
    busy()
    first.set(
      "session_1",
      unknown({ lastMessage: { text: NOTE, at: now.toISOString() } }),
    )
    await pass()
    await pass(10)
    await pass()
    expect(await run.read()).toMatchObject({ branch: "codex/session_1" })
    expect((await run.read()).state).not.toBe("session_running")
    expect(second.sessions.size).toBe(0)
  })

  it("looks anew at a lost one that took a comment", async () => {
    first.oneTurn = true
    const run = await atWork()
    run.pushed("codex/session_1")
    const { issueId } = await run.read()
    await comment(issueId)
    const said = { text: NOTE, at: now.toISOString() }
    first.set("session_1", unknown({ lastMessage: said }))
    const takesAgain = busy()
    await pass()
    takesAgain()
    await pass(10)
    expect(first.sessions.get("session_1")!.messages).toHaveLength(1)
    first.set("session_1", unknown({ lastMessage: said }))
    await pass()
    await pass(9)
    expect(await run.read()).toMatchObject({
      state: "session_running",
      sessionId: "session_1",
    })
  })
})

describe("a pull request whose session is lost", () => {
  const bench = pullBench(
    () => test,
    () => fakes,
  )

  async function fixing() {
    bench.reset()
    const repo = await bench.repo()
    bench.open(repo.fullName, 1)
    await requestMerge(test.db, {
      orgId: repo.orgId,
      repoId: repo.id,
      number: 1,
      head: "sha:topic-1",
      base: "main",
      fix: true,
      acceptNoChecks: false,
      by: "Kim",
      mcp: false,
      now: bench.now(),
    })
    await bench.pass()
    expect((await bench.run(repo.id)).state).toBe("running")
    return repo
  }

  it("goes on at another provider, from what was pushed", async () => {
    const repo = await fixing()
    const at = `${repo.fullName}:codex/session_1`
    fakes.forge.branches.add(at)
    fakes.forge.diffs.set(at, {
      files: ["src/a.ts"],
      additions: 1,
      deletions: 0,
    })
    first.set("session_1", unknown())
    await bench.pass()
    await bench.pass(9)
    expect(second.sessions.size).toBe(0)
    await bench.pass()
    await bench.pass()
    expect(await bench.run(repo.id)).toMatchObject({
      state: "running",
      fixerId: "second",
    })
    expect(first.sessions.get("session_1")!.stopped).toBe(true)
    expect(second.sessions.get("session_1")!.run.task).toContain(
      "`codex/session_1`",
    )
  })

  it("goes on at another provider after it ran too long", async () => {
    const repo = await fixing()
    await bench.pass(6 * 60 + 5)
    await bench.pass()
    expect(await bench.run(repo.id)).toMatchObject({
      state: "running",
      fixerId: "second",
    })
  })

  it("waits for that one's end where the stop did not end it", async () => {
    first.oneTurn = true
    const repo = await fixing()
    await bench.pass(6 * 60 + 5)
    await bench.pass()
    expect(await bench.run(repo.id)).toMatchObject({
      state: "starting",
      error: LEFT.tooLong,
      blockedOn: LEFT.waits,
    })
    expect(second.sessions.size).toBe(0)
    first.set("session_1", { state: "turn_ended" })
    await bench.pass()
    expect(await bench.run(repo.id)).toMatchObject({
      state: "running",
      fixerId: "second",
    })
  })
})
