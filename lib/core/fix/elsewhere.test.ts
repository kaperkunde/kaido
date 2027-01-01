import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { FixerUsage } from "@/lib/core/contracts/fixer"
import { cardOfIssue } from "@/lib/core/cards/read"
import { pressables } from "@/lib/core/cards/press"
import { overrides } from "@/lib/core/overrides"
import { FIXERS } from "@/lib/strings/fixers"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApp, makeIssue, makeRepo, makeReport } from "@/test/factories"
import { fakeFixer, resetOverrides, useFakes } from "@/test/fakes"

import { retryFixRun } from "./control"
import { chooseHow } from "./providers"
import { queueFixRun } from "./queue"
import { timelineOf } from "./store"
import { tick } from "./tick"
import { setPause } from "./usage"

/** A provider whose sessions end with nothing, and where the run goes then. */

const MINUTE = 60_000
// Trying again goes by the real clock.
const START = new Date()
const RESET = new Date(START.getTime() + 7 * 24 * 60 * MINUTE)

let test: TestDb
let first: ReturnType<typeof useFakes>["fixer"]
let forge: ReturnType<typeof useFakes>["forge"]
let second: ReturnType<typeof fakeFixer>
let now: Date

const plan = (usedPercent: number): FixerUsage => ({
  extra: false,
  windows: [{ usedPercent, resetsAt: RESET, shared: true }],
})

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  ;({ fixer: first, forge } = useFakes())
  second = fakeFixer()
  overrides.fixers = { second }
  first.about = { name: "First" }
  second.about = { name: "Second" }
  first.plan = plan(50)
  second.plan = plan(20)
  now = START
  await test.db.fixRun.deleteMany()
  await test.db.leftSession.deleteMany()
  await test.db.fixerConnection.deleteMany()
  await test.db.installSettings.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
  await test.db.fixerConnection.create({ data: { id: "second", position: 1 } })
  await chooseHow(test.db, { choice: "order", order: ["install", "second"] })
})

const read = (id: string) => test.db.fixRun.findUniqueOrThrow({ where: { id } })
const events = async (id: string) =>
  timelineOf(await read(id)).map(({ event }) => event)
const change = (data: { privateRepos?: boolean; enabled?: boolean }) =>
  test.db.fixerConnection.update({ where: { id: "second" }, data })

/** The second one is out of usage, or has some again. */
async function secondIs(usedPercent: number) {
  second.plan = plan(usedPercent)
  await test.db.fixerConnection.update({
    where: { id: "second" },
    data: { limitedAt: null, limitResetsAt: null, nextStartAt: null },
  })
}

async function pass(minutes = 1) {
  now = new Date(now.getTime() + minutes * MINUTE)
  await tick(test.db, now)
}

async function queue({ reproduceOnly = false } = {}) {
  const app = await makeApp(test.db)
  const repo = await makeRepo(test.db, { appId: app.id })
  const issue = await makeIssue(test.db, {
    appId: app.id,
    status: "fix_running",
    ...(reproduceOnly ? { kind: "bug", lastReviewedAt: now } : {}),
  })
  await makeReport(test.db, { issueId: issue.id, text: "Export fails" })
  const queued = await queueFixRun(test.db, {
    issueId: issue.id,
    repoId: repo.id,
    reproduceOnly,
  })
  if (!queued.ok) throw new Error(queued.message)
  return {
    id: queued.fixRun.id,
    card: () => cardOfIssue(test.db, issue.orgId, issue.number, now),
  }
}

/** Its session ends with these words and nothing else. */
async function endsEmpty(id: string, text = "All done.") {
  const { fixerId, sessionId } = await read(id)
  const fixer = fixerId === "second" ? second : first
  fixer.set(sessionId!, {
    state: "turn_ended",
    lastMessage: { text, at: new Date(now.getTime() + MINUTE).toISOString() },
  })
  await pass()
  // The next one starts, if there is one.
  await pass()
}

/** Until a person has to decide. */
async function failsEverywhere(id: string) {
  for (let turn = 0; turn < 4; turn++) await endsEmpty(id)
  expect((await read(id)).state).toBe("failed")
}

describe("a provider whose sessions end with nothing", () => {
  it("gets two, then the next one gets the run, which says so", async () => {
    const { id } = await queue()
    await pass()
    await endsEmpty(id)
    expect(await read(id)).toMatchObject({
      state: "session_running",
      fixerId: "install",
    })
    await endsEmpty(id)
    const run = await read(id)
    expect(run).toMatchObject({ state: "session_running", fixerId: "second" })
    expect(run.fixerWhy).toContain(FIXERS.why.empty(["First"]))
    expect(await events(id)).toContain(FIXERS.goesElsewhere)
    expect(first.sessions.size).toBe(2)
  })

  it("leaves it to a person once each had two, with why", async () => {
    const { id, card } = await queue()
    await pass()
    for (let turn = 0; turn < 3; turn++) await endsEmpty(id)
    await endsEmpty(id, "I could not push: 403. Somebody has to look.")
    const run = await read(id)
    expect(run.state).toBe("failed")
    expect(run.error).toBe(
      "First ended 2 sessions and Second ended 2 sessions without a result. The last one said: “I could not push: 403.”",
    )
    expect(second.sessions.size).toBe(2)
    expect((await card())?.summary).toContain(run.error)
  })

  it("does not go on where there is no usage left", async () => {
    await secondIs(100)
    const { id } = await queue()
    await pass()
    await endsEmpty(id)
    await endsEmpty(id)
    expect((await read(id)).state).toBe("failed")
    expect(second.sessions.size).toBe(0)
  })

  it("never brings private work to one that may not have it", async () => {
    await change({ privateRepos: false })
    const { id, card } = await queue()
    await pass()
    await endsEmpty(id)
    await endsEmpty(id)
    expect((await read(id)).state).toBe("failed")
    expect(await retryFixRun(test.db, id, "Ana", "second")).toMatchObject({
      ok: false,
      message: FIXERS.notPrivate("Second"),
    })
    // No choice, so none is shown.
    expect((await card())?.answers.map(({ label }) => label)).toEqual(["Fix"])
    await pass()
    expect(second.sessions.size).toBe(0)
  })

  it("moves on while a person has paused it, once that is over", async () => {
    const { id } = await queue()
    await pass()
    await endsEmpty(id)
    await setPause(test.db, true, "Ana", now)
    await endsEmpty(id)
    expect((await read(id)).state).toBe("starting")
    await setPause(test.db, false, "Ana", now)
    await pass()
    expect((await read(id)).fixerId).toBe("second")
  })

  it("asks a person when the next one is gone before it starts", async () => {
    const { id } = await queue()
    await pass()
    await endsEmpty(id)
    await setPause(test.db, true, "Ana", now)
    await endsEmpty(id)
    await change({ enabled: false })
    await setPause(test.db, false, "Ana", now)
    await pass()
    expect(await read(id)).toMatchObject({
      state: "failed",
      error: expect.stringContaining("First ended 2 sessions"),
    })
    expect(first.sessions.size).toBe(2)
  })

  it("counts anew after a push", async () => {
    const { id } = await queue()
    await pass()
    await endsEmpty(id)
    const run = await read(id)
    const { fullName } = await test.db.repo.findUniqueOrThrow({
      where: { id: run.repoId },
    })
    forge.branches.add(`${fullName}:claude/fix`)
    forge.diffs.set(`${fullName}:claude/fix`, {
      files: ["src/a.ts"],
      additions: 1,
      deletions: 0,
    })
    first.set(run.sessionId!, { state: "turn_ended", branch: "claude/fix" })
    await pass()
    expect((await read(id)).state).not.toBe("failed")
    expect(second.sessions.size).toBe(0)
  })
})

describe("a next provider that cannot take it", () => {
  async function secondEndsOne() {
    const { id, card } = await queue()
    await pass()
    for (let turn = 0; turn < 2; turn++) await endsEmpty(id)
    expect((await read(id)).fixerId).toBe("second")
    return { id, card }
  }

  it("asks a person after a while, with who ended it and why", async () => {
    const { id, card } = await secondEndsOne()
    second.signedIn = false
    await endsEmpty(id)
    for (let turn = 0; turn < 3; turn++) await pass(15)
    expect(await read(id)).toMatchObject({
      state: "starting",
      blockedOn: FIXERS.signedOut,
    })
    await pass(20)
    const run = await read(id)
    expect(run).toMatchObject({
      state: "failed",
      error: `First ended 2 sessions and Second ended 1 session without a result. ${FIXERS.signedOut}`,
    })
    expect((await card())?.summary).toContain(FIXERS.signedOut)
    expect(
      (await events(id)).filter((event) => event === FIXERS.noneNow),
    ).toHaveLength(1)
  })

  it("asks nobody when it is back in time", async () => {
    const { id } = await secondEndsOne()
    second.signedIn = false
    await endsEmpty(id)
    await pass(30)
    second.signedIn = true
    await pass()
    expect(await read(id)).toMatchObject({
      state: "session_running",
      fixerId: "second",
    })
  })
})

describe("trying it again", () => {
  it("starts at the one that did not fail last", async () => {
    await secondIs(100)
    const { id } = await queue()
    await pass()
    await endsEmpty(id)
    await endsEmpty(id)
    await secondIs(20)
    expect((await retryFixRun(test.db, id, "Ana")).ok).toBe(true)
    await pass()
    expect(await read(id)).toMatchObject({
      state: "session_running",
      fixerId: "second",
    })
  })

  it("goes on in its own session where no other can take it", async () => {
    await change({ enabled: false })
    const { id } = await queue()
    await pass()
    await endsEmpty(id)
    await endsEmpty(id)
    const { sessionId } = await read(id)
    expect((await retryFixRun(test.db, id, "Ana")).ok).toBe(true)
    await pass()
    expect(await read(id)).toMatchObject({
      state: "session_running",
      sessionId,
    })
  })

  it("goes where a person says, from the card too", async () => {
    const { id, card } = await queue()
    await pass()
    await failsEverywhere(id)
    const buttons = pressables((await card())!)
    expect(buttons.map(({ label, act }) => [label, act])).toEqual(
      expect.arrayContaining([
        [
          `${FIXERS.tryAt}: First`,
          { do: "retry", runId: id, provider: "install" },
        ],
        [
          `${FIXERS.tryAt}: Second`,
          { do: "retry", runId: id, provider: "second" },
        ],
      ]),
    )
    expect((await retryFixRun(test.db, id, "Ana", "install")).ok).toBe(true)
    await pass()
    const run = await read(id)
    expect(run).toMatchObject({ state: "session_running", fixerId: "install" })
    expect(run.fixerWhy).toContain(FIXERS.why.named)
    expect(first.sessions.size).toBe(3)
  })

  it("takes only a provider that is there and on", async () => {
    const { id } = await queue()
    await pass()
    await failsEverywhere(id)
    const at = (provider: string) => retryFixRun(test.db, id, "Ana", provider)
    expect(await at("gone")).toMatchObject({ message: FIXERS.notThere })
    await change({ enabled: false })
    expect(await at("second")).toMatchObject({
      message: FIXERS.isOff("Second"),
    })
    expect((await read(id)).state).toBe("failed")
  })

  it("does not take an open pull request from its session", async () => {
    const { id, card } = await queue()
    await pass()
    await failsEverywhere(id)
    await test.db.fixRun.update({
      where: { id },
      data: { prNumber: 7, branch: "claude/fix" },
    })
    expect(await retryFixRun(test.db, id, "Ana", "install")).toMatchObject({
      message: FIXERS.pullStays,
    })
    expect(
      (await card())?.answers.some(({ label }) => label === FIXERS.tryAt),
    ).toBe(false)
  })

  it("tells the new run of a reproduction where the last one failed", async () => {
    await secondIs(100)
    const { id } = await queue({ reproduceOnly: true })
    await pass()
    await endsEmpty(id)
    await endsEmpty(id)
    expect((await read(id)).state).toBe("failed")
    await secondIs(20)
    const again = await retryFixRun(test.db, id, "Ana")
    if (!again.ok) throw new Error(again.message)
    await pass()
    expect(again.runId).not.toBe(id)
    expect((await read(again.runId)).fixerId).toBe("second")
  })

  it("starts elsewhere after a session that ran too long", async () => {
    await secondIs(100)
    const { id } = await queue()
    await pass()
    first.set("session_1", { state: "working" })
    await pass(6 * 60 + 5)
    expect((await read(id)).state).toBe("failed")
    await secondIs(20)
    expect((await retryFixRun(test.db, id, "Ana")).ok).toBe(true)
    await pass()
    expect((await read(id)).fixerId).toBe("second")
  })

  it("waits for the provider that a person named", async () => {
    await secondIs(100)
    const { id } = await queue()
    await pass()
    for (let turn = 0; turn < 2; turn++) await endsEmpty(id)
    expect((await read(id)).state).toBe("failed")
    expect((await retryFixRun(test.db, id, "Ana", "second")).ok).toBe(true)
    await pass()
    await pass()
    expect(await read(id)).toMatchObject({
      state: "queued",
      blockedOn: FIXERS.onlyWaiting,
    })
    expect(first.sessions.size).toBe(2)
    await secondIs(20)
    await pass()
    expect(await read(id)).toMatchObject({
      state: "session_running",
      fixerId: "second",
    })
  })
})

describe("a session that is left while its provider does not answer", () => {
  const old = () => first.sessions.get("session_1")!
  /** It ran past its time, and nobody can tell. */
  async function lost({ alone = true } = {}) {
    if (alone) await secondIs(100)
    const unavailable = async () =>
      ({ ok: false, code: "UNAVAILABLE", message: "No answer." }) as const
    const works = { stop: first.stop, archive: first.archive }
    const { id } = await queue()
    await pass()
    Object.assign(first, { stop: unavailable, archive: unavailable })
    first.down = true
    await pass(6 * 60 + 5)
    expect((await read(id)).state).toBe(alone ? "failed" : "session_running")
    await secondIs(20)
    return {
      id,
      answers() {
        Object.assign(first, works)
        first.down = false
      },
    }
  }

  it("is stopped later, also once the run is elsewhere", async () => {
    const { id, answers } = await lost()
    expect((await retryFixRun(test.db, id, "Ana")).ok).toBe(true)
    await pass()
    expect((await read(id)).fixerId).toBe("second")
    await pass(11)
    expect(await test.db.leftSession.count()).toBe(1)
    answers()
    await pass(11)
    expect(old()).toMatchObject({ stopped: true, archived: true })
    expect(await test.db.leftSession.count()).toBe(0)
    expect(second.sessions.get("session_1")!.stopped).toBe(false)
  })

  it("is stopped later where the run went on by itself", async () => {
    const { id, answers } = await lost({ alone: false })
    await pass()
    expect(await read(id)).toMatchObject({
      state: "session_running",
      fixerId: "second",
    })
    answers()
    await pass(11)
    expect(old()).toMatchObject({ stopped: true, archived: true })
  })

  it("is stopped without another try too", async () => {
    const { answers } = await lost()
    answers()
    await pass(11)
    expect(old().stopped).toBe(true)
  })

  it("is left alone where the run goes on in it", async () => {
    await change({ enabled: false })
    const { id, answers } = await lost()
    answers()
    expect((await retryFixRun(test.db, id, "Ana")).ok).toBe(true)
    await pass(11)
    await pass(11)
    expect(await read(id)).toMatchObject({ sessionId: "session_1" })
    expect(old().stopped).toBe(false)
    expect(await test.db.leftSession.count()).toBe(0)
  })

  it("is forgotten in the end", async () => {
    await lost()
    await pass(8 * 24 * 60)
    expect(await test.db.leftSession.count()).toBe(0)
  })
})
