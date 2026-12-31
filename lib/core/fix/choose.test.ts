import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { FixerUsage } from "@/lib/core/contracts/fixer"
import { overrides } from "@/lib/core/overrides"
import type { Prisma } from "@/lib/generated/prisma/client"
import { FIXERS } from "@/lib/strings/fixers"
import { withAsk } from "@/test/ask"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApp, makeIssue, makeRepo, makeReport } from "@/test/factories"
import { fakeFixer, resetOverrides, useFakes } from "@/test/fakes"

import { chooseHow, updateFixer } from "./providers"
import { queueFixRun } from "./queue"
import { timelineOf } from "./store"
import { tick } from "./tick"
import { pauseView, setPause, STOP_STARTING_AT } from "./usage"

/** Several session providers, and which one a new session starts on. */

const MINUTE = 60_000
const START = new Date("2026-12-22T16:30:00Z")
const RESET = new Date("2026-12-22T18:40:00Z")

let test: TestDb
let main: ReturnType<typeof useFakes>["fixer"]
let forge: ReturnType<typeof useFakes>["forge"]
let second: ReturnType<typeof fakeFixer>
let now: Date

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  ;({ fixer: main, forge } = useFakes())
  second = fakeFixer()
  overrides.fixers = { second }
  main.about = { name: "First" }
  second.about = { name: "Second" }
  main.plan = plan(50)
  second.plan = plan(20)
  now = START
  await test.db.fixRun.deleteMany()
  await test.db.fixerConnection.deleteMany()
  await test.db.installSettings.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
  await connect()
})

const plan = (
  usedPercent: number,
  more: Partial<FixerUsage> = {},
): FixerUsage => ({
  extra: false,
  windows: [{ usedPercent, resetsAt: RESET, shared: true }],
  ...more,
})

const connect = (data: Partial<Prisma.FixerConnectionCreateInput> = {}) =>
  test.db.fixerConnection.create({
    data: { id: "second", position: 1, ...data },
  })
const change = (data: Prisma.FixerConnectionUpdateInput) =>
  test.db.fixerConnection.update({ where: { id: "second" }, data })
const inOrder = () =>
  chooseHow(test.db, { choice: "order", order: ["install", "second"] })

async function pass(minutes = 1) {
  now = new Date(now.getTime() + minutes * MINUTE)
  await tick(test.db, now)
}

async function queue({
  confidential = false,
  repo: given,
  ...settings
}: Partial<Prisma.RepoUncheckedCreateInput> & {
  confidential?: boolean
  repo?: { id: string; appId: string }
} = {}) {
  const appId = given?.appId ?? (await makeApp(test.db)).id
  const repo = given ?? (await makeRepo(test.db, { appId, ...settings }))
  const issue = await makeIssue(test.db, {
    appId,
    confidential,
    status: "fix_running",
  })
  await makeReport(test.db, { issueId: issue.id, text: "Export fails" })
  const queued = await queueFixRun(test.db, {
    issueId: issue.id,
    repoId: repo.id,
  })
  if (!queued.ok) throw new Error(queued.message)
  return { id: queued.fixRun.id, repo: { id: repo.id, appId } }
}
const read = (id: string) => test.db.fixRun.findUniqueOrThrow({ where: { id } })

describe("automatic", () => {
  it("takes the plan with the most left, and says what ran and why", async () => {
    const { id } = await queue()
    await pass()
    expect(second.sessions.size).toBe(1)
    expect(main.sessions.size).toBe(0)
    expect(await read(id)).toMatchObject({
      state: "session_running",
      fixerId: "second",
      fixerName: "Second",
      fixerWhy: FIXERS.why.left(80),
    })
    expect(timelineOf(await read(id)).at(-1)?.detail).toContain("Second")
  })

  it("takes a plan before a budget, and a budget before no figure", async () => {
    main.plan = plan(90)
    second.plan = plan(1, { budget: true })
    await queue()
    await pass()
    expect(main.sessions.size).toBe(1)

    main.plan = null
    const { id } = await queue()
    await pass()
    expect((await read(id)).fixerId).toBe("second")
  })

  it("takes one that can clone what the run reads", async () => {
    second.about = { readRepos: 0 }
    const { id } = await queue()
    await test.db.fixRun.update({
      where: { id },
      data: { reads: [{ repo: "acme/ui", private: true }] },
    })
    await pass()
    expect((await read(id)).fixerId).toBe("install")
  })

  it("takes any where the session clones what it reads itself", async () => {
    second.about = { readRepos: 0 }
    const { id } = await queue()
    await test.db.fixRun.update({
      where: { id },
      data: { reads: [{ repo: "acme/ui", private: false }] },
    })
    await pass()
    expect((await read(id)).fixerId).toBe("second")
  })

  it("keeps the model that the session says it has", async () => {
    const { id } = await queue()
    await pass()
    second.set("session_1", { state: "working", model: "big-1" })
    await pass()
    expect((await read(id)).fixerModel).toBe("big-1")
  })
})

describe("in order", () => {
  it("uses the first until it is spent, then the next, and goes back", async () => {
    await inOrder()
    const first = await queue()
    await pass()
    expect((await read(first.id)).fixerId).toBe("install")

    main.plan = plan(97)
    const next = await queue()
    await pass()
    expect(await read(next.id)).toMatchObject({
      fixerId: "second",
      fixerWhy: FIXERS.why.next,
    })
    // One of them has usage left, so nothing is paused.
    expect(await pauseView(test.db, now)).toBeNull()
    // The one at work stays where it is.
    expect(await read(first.id)).toMatchObject({
      state: "session_running",
      fixerId: "install",
    })

    main.plan = plan(3)
    now = new Date(RESET.getTime() + 5 * MINUTE)
    const back = await queue()
    await pass()
    expect((await read(back.id)).fixerId).toBe("install")
  })

  it("goes to the next from a provider's maximum on, 90% at first", async () => {
    await inOrder()
    const goesTo = async (used: number) => {
      main.plan = plan(used)
      const { id } = await queue()
      await pass()
      return (await read(id)).fixerId
    }
    expect(await goesTo(89)).toBe("install")
    expect(await goesTo(90)).toBe("second")
    // A higher maximum counts at once, not only after the reset.
    await updateFixer(test.db, "install", { maxPercent: 98 }, now)
    expect(await goesTo(97)).toBe("install")
    await updateFixer(test.db, "install", { maxPercent: 40 }, now)
    now = new Date(now.getTime() + 5 * MINUTE)
    expect(await goesTo(40)).toBe("second")
  })

  it("waits once all are at their maximum, also with extra usage", async () => {
    await inOrder()
    await updateFixer(test.db, "second", { maxPercent: 50 }, now)
    main.plan = plan(100, { extra: true })
    second.plan = plan(50)
    const { id } = await queue()
    await pass()
    expect((await read(id)).state).toBe("queued")
    expect(await pauseView(test.db, now)).toMatchObject({ reason: "usage" })

    // All of it: then the plan goes on for money.
    await updateFixer(test.db, "install", { maxPercent: 100 }, now)
    await pass()
    expect((await read(id)).fixerId).toBe("install")
  })

  it("keeps the maximum where the reset is not known, but for a press", async () => {
    await inOrder()
    await updateFixer(test.db, "second", { enabled: false })
    main.plan = {
      extra: false,
      windows: [{ usedPercent: 92, resetsAt: null, shared: true }],
    }
    const { id } = await queue()
    await pass()
    await pass(31)
    await pass(31)
    expect((await read(id)).state).toBe("queued")
    await setPause(test.db, false, "Ann", now)
    await pass()
    expect((await read(id)).state).toBe("session_running")
  })

  it("has no maximum of its own while the choice is automatic", async () => {
    await inOrder()
    await updateFixer(test.db, "second", { enabled: false })
    main.plan = plan(STOP_STARTING_AT - 1)
    const { id } = await queue()
    await pass()
    expect((await read(id)).state).toBe("queued")
    await chooseHow(test.db, { choice: "automatic" }, now)
    await pass()
    expect((await read(id)).state).toBe("session_running")
  })

  it("passes over one that does not start, at no cost of a try", async () => {
    await inOrder()
    main.broken = "There is no environment for that repository."
    const { id } = await queue()
    await pass()
    await pass()
    expect(await read(id)).toMatchObject({
      state: "session_running",
      fixerId: "second",
      failedFixers: [],
      attempts: 1,
    })
    expect((await read(id)).fixerWhy).toContain("did not start it")
    expect(timelineOf(await read(id)).map((entry) => entry.event)).toContain(
      FIXERS.passedOver("First"),
    )
  })

  it("gives up when none of them starts it", async () => {
    main.broken = second.broken = "No."
    const { id } = await queue()
    for (let turn = 0; turn < 6; turn++) await pass()
    expect((await read(id)).state).toBe("failed")
  })

  it("waits for one that is out of usage when the other does not start", async () => {
    await inOrder()
    main.broken = "There is no environment for that repository."
    second.plan = plan(100)
    const { id, repo } = await queue({ parallelFixes: 1 })
    for (let turn = 0; turn < 4; turn++) await pass()
    expect(await read(id)).toMatchObject({
      state: "queued",
      blockedOn: FIXERS.onlyWaiting,
      failedFixers: ["install"],
    })
    // It holds no place meanwhile.
    main.broken = null
    const next = await queue({ repo })
    await pass()
    expect((await read(next.id)).state).toBe("session_running")
    await test.db.fixRun.delete({ where: { id: next.id } })

    second.plan = plan(3)
    now = new Date(RESET.getTime() + 5 * MINUTE)
    await pass()
    expect(await read(id)).toMatchObject({
      state: "session_running",
      fixerId: "second",
    })
  })

  it("asks a person when that one does not start it either", async () => {
    await inOrder()
    main.broken = second.broken = "No."
    second.plan = plan(100)
    const { id } = await queue()
    for (let turn = 0; turn < 4; turn++) await pass()
    expect((await read(id)).state).toBe("queued")
    second.plan = plan(3)
    now = new Date(RESET.getTime() + 5 * MINUTE)
    await pass()
    await pass()
    expect(await read(id)).toMatchObject({ state: "failed", error: "No." })
  })

  it("asks a person when that one is turned off meanwhile", async () => {
    await inOrder()
    main.broken = "No."
    second.plan = plan(100)
    const { id } = await queue()
    for (let turn = 0; turn < 4; turn++) await pass()
    await updateFixer(test.db, "second", { enabled: false })
    await pass()
    expect(await read(id)).toMatchObject({ state: "failed", error: "No." })
  })

  it("passes over one that does not answer or is signed out", async () => {
    await inOrder()
    main.down = true
    const one = await queue()
    await pass()
    expect((await read(one.id)).fixerId).toBe("second")
    main.down = false
    main.signedIn = false
    const two = await queue()
    await pass()
    expect((await read(two.id)).fixerId).toBe("second")
  })
})

describe("what a provider may get", () => {
  it("does not take one with no figure for unlimited", async () => {
    second.plan = null
    await change({ uncapped: false })
    await updateFixer(test.db, "install", { enabled: false })
    const { id } = await queue()
    await pass()
    expect(second.sessions.size).toBe(0)
    expect(await read(id)).toMatchObject({
      state: "queued",
      blockedOn: FIXERS.noLimit,
    })
    await updateFixer(test.db, "second", { uncapped: true })
    await pass()
    expect((await read(id)).fixerId).toBe("second")
  })

  it("keeps private work from one that may not have it", async () => {
    await change({ privateRepos: false })
    const seen = (fullName: string, hidden: boolean) =>
      forge.repositories.push({
        archived: false,
        fullName,
        private: hidden,
      })
    seen("acme/open", false)
    seen("acme/closed", true)
    const runs = {
      open: await queue({ fullName: "acme/open" }),
      closed: await queue({ fullName: "acme/closed" }),
      unknown: await queue({ fullName: "acme/unknown" }),
    }
    const secret = await queue({
      repo: (await queue({ fullName: "acme/open" })).repo,
      confidential: true,
    })
    await pass()
    expect((await read(runs.open.id)).fixerId).toBe("second")
    expect((await read(runs.closed.id)).fixerId).toBe("install")
    expect((await read(runs.unknown.id)).fixerId).toBe("install")
    expect((await read(secret.id)).fixerId).not.toBe("second")
  })

  it("lets others go first while only one waits for its provider", async () => {
    await change({ privateRepos: false })
    main.plan = plan(100)
    forge.repositories.push({
      archived: false,
      fullName: "acme/free",
      private: false,
    })
    const app = await makeApp(test.db)
    const repo = await makeRepo(test.db, {
      appId: app.id,
      fullName: "acme/free",
    })
    const at = { id: repo.id, appId: app.id }
    const waits = await queue({ repo: at, confidential: true })
    const goes = await queue({ repo: at })
    await pass()
    expect(await read(waits.id)).toMatchObject({
      state: "queued",
      blockedOn: FIXERS.onlyWaiting,
    })
    expect((await read(goes.id)).fixerId).toBe("second")
  })
})

describe("a run that no provider may take", () => {
  it("says why, and does not hold up the next one", async () => {
    await change({ privateRepos: false })
    await updateFixer(test.db, "install", { enabled: false })
    forge.repositories.push({
      archived: false,
      fullName: "acme/one-place",
      private: false,
    })
    const app = await makeApp(test.db)
    const { id: repoId } = await makeRepo(test.db, {
      appId: app.id,
      fullName: "acme/one-place",
      parallelFixes: 1,
    })
    const repo = { id: repoId, appId: app.id }
    const secret = await queue({ repo, confidential: true })
    const open = await queue({ repo })
    await pass()
    expect(await read(secret.id)).toMatchObject({
      state: "queued",
      blockedOn: FIXERS.noPrivate,
    })
    expect((await read(open.id)).fixerId).toBe("second")
  })
})

describe("a session that is there", () => {
  it("goes on where it is after an answer, whatever has more left", async () => {
    main.plan = plan(1)
    const { id } = await queue()
    await pass()
    main.set("session_1", {
      state: "turn_ended",
      lastMessage: {
        text: `KAIDO-ABANDON: needs_person\n${withAsk("Which one?")}`,
        at: now.toISOString(),
      },
    })
    await pass()
    expect((await read(id)).state).toBe("paused")
    main.plan = plan(80)
    await test.db.fixRun.update({
      where: { id },
      data: { state: "queued", abandonReason: null },
    })
    await pass()
    expect(await read(id)).toMatchObject({ fixerId: "install" })
    expect(main.sessions.get("session_1")!.messages).toHaveLength(1)
    expect(second.sessions.size).toBe(0)
  })

  it("starts anew elsewhere once its provider is gone", async () => {
    const { id } = await queue()
    await pass()
    expect((await read(id)).fixerId).toBe("second")
    await test.db.fixRun.update({
      where: { id },
      data: { state: "queued", limitedAt: now },
    })
    delete overrides.fixers
    await test.db.fixerConnection.delete({ where: { id: "second" } })
    await pass()
    await pass()
    expect(await read(id)).toMatchObject({
      state: "session_running",
      fixerId: "install",
    })
  })
})

describe("the pause", () => {
  it("is there once every provider is out, until the first is back", async () => {
    main.plan = plan(100)
    second.plan = {
      extra: false,
      windows: [
        {
          usedPercent: 100,
          resetsAt: new Date("2026-12-22T17:00:00Z"),
          shared: true,
        },
      ],
    }
    const { id } = await queue()
    await pass()
    expect((await read(id)).state).toBe("queued")
    expect(await pauseView(test.db, now)).toMatchObject({
      reason: "usage",
      resetsAt: new Date("2026-12-22T17:00:00Z"),
    })
  })

  it("holds for all of them when a person set it", async () => {
    await setPause(test.db, true, "Ann", now)
    const { id } = await queue()
    await pass()
    expect((await read(id)).state).toBe("queued")
    await setPause(test.db, false, "Ann", now)
    await pass()
    expect((await read(id)).state).toBe("session_running")
  })
})
