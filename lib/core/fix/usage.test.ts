import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { getFixerStatus, setFixerPause } from "@/lib/core/actions/fix"
import { commentToFixer, setVerdict } from "@/lib/core/actions/review"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import type { FixerUsage } from "@/lib/core/contracts/fixer"
import { startPullCare } from "@/lib/core/pulls/care"
import type { Prisma } from "@/lib/generated/prisma/client"
import { LIMIT, RESUME } from "@/lib/strings/fix"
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
import { ciCheck, pullBench } from "@/test/pulls"

import { finishFixerLogin } from "./connection"
import { queueFixRun } from "./queue"
import { timelineOf } from "./store"
import { tick } from "./tick"
import { pauseView, STOP_STARTING_AT } from "./usage"

/** The Claude account runs out of usage, or a person pauses the queue. */

const MINUTE = 60_000
/** Half past four, with the session limit resetting at 18:40. */
const START = new Date("2026-12-22T16:30:00Z")
const RESET = new Date("2026-12-22T18:40:00Z")
const HIT = "You've hit your session limit · resets 6:40pm"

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
  now = START
  await test.db.fixRun.deleteMany()
  await test.db.pullRun.deleteMany()
  await test.db.fixerConnection.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})

async function pass(minutes = 1) {
  now = new Date(now.getTime() + minutes * MINUTE)
  await tick(test.db, now)
}
/** The scheduler goes round until then: in larger steps while it is far. */
async function until(time: Date) {
  while (now < time) {
    const left = (time.getTime() - now.getTime()) / MINUTE
    await pass(left > 15 ? 10 : 1)
  }
}
const at = (time: string) => new Date(`2026-12-22T${time}:00Z`)

async function setUp(settings: Partial<Prisma.RepoUncheckedCreateInput> = {}) {
  const app = await makeApp(test.db)
  const repo = await makeRepo(test.db, { appId: app.id, ...settings })
  return { ...(await another({ app, repo })), app, repo }
}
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
type Fix = Awaited<ReturnType<typeof setUp>>

const read = (id: string) => test.db.fixRun.findUniqueOrThrow({ where: { id } })
const states = async (fixes: { id: string }[]) =>
  Promise.all(fixes.map(async ({ id }) => (await read(id)).state))
const events = async (id: string) =>
  timelineOf(await read(id)).map((entry) => entry.event)
const session = async (id: string) =>
  fakes.fixer.sessions.get((await read(id)).sessionId!)!
const say = async (id: string, text: string, branch?: string) =>
  fakes.fixer.set((await read(id)).sessionId!, {
    state: "turn_ended",
    branch,
    lastMessage: { text, at: now.toISOString() },
  })
const works = async (id: string) =>
  fakes.fixer.set((await read(id)).sessionId!, { state: "working" })
const pause = () => pauseView(test.db, now)
const ctx = (fix: Fix): ActionCtx => ({
  db: test.db,
  admin,
  orgId: fix.app.orgId,
  now,
})
const press = (fix: Fix, paused: boolean) =>
  executeAction(setFixerPause, ctx(fix), { paused })

const plan = (
  fiveHour: number,
  weekly = 40,
  { extra = false, resetsAt = RESET as Date | null } = {},
): FixerUsage => ({
  extra,
  windows: [
    { usedPercent: fiveHour, resetsAt, shared: true },
    {
      usedPercent: weekly,
      resetsAt: new Date("2026-12-25T22:00:00Z"),
      shared: true,
    },
  ],
})

async function pushed(fix: Fix) {
  const key = `${fix.repo.fullName}:claude/work`
  fakes.forge.branches.add(key)
  fakes.forge.heads.set(key, "one")
  fakes.forge.diffs.set(key, { files: ["a.ts"], additions: 1, deletions: 0 })
  await say(fix.id, "Pushed.", "claude/work")
}

describe("a session that reaches the limit in the middle", () => {
  it("is paused, not failed, and the same one goes on after the reset", async () => {
    const fix = await setUp({ parallelFixes: 1 })
    const next = await another(fix)
    await pass()
    const { sessionId } = await read(fix.id)
    await say(fix.id, HIT)
    await pass()

    expect(await read(fix.id)).toMatchObject({
      state: "queued",
      sessionId,
      attempts: 1,
      finishedAt: null,
      abandonReason: null,
    })
    // Nobody is asked anything.
    const issue = await test.db.issue.findUniqueOrThrow({
      where: { id: fix.issue.id },
    })
    expect(issue.status).toBe("fix_running")
    expect(await pause()).toMatchObject({
      reason: "usage",
      resetsAt: RESET,
      percent: null,
      trying: false,
    })

    await until(at("18:41"))
    expect(fakes.fixer.sessions.size).toBe(1)
    expect((await session(fix.id)).messages).toEqual([])

    await pass(2)
    expect(await read(fix.id)).toMatchObject({
      state: "session_running",
      sessionId,
      limitedAt: null,
    })
    const { messages } = await session(fix.id)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain(LIMIT.words)
    expect(messages[0]).toContain(RESUME.goOn)
    expect(messages[0]).not.toContain(RESUME.noWords)
    // Its old words do not pause it again.
    await pass()
    expect((await read(fix.id)).state).toBe("session_running")

    await pushed(fix)
    await pass()
    expect((await read(fix.id)).state).toBe("pr_open")
    expect(await pause()).toBeNull()
    await pass()
    expect((await read(next.id)).state).toBe("session_running")
    expect((await events(fix.id)).filter((e) => e === LIMIT.stopped)).toEqual([
      LIMIT.stopped,
    ])
  })

  it("does not run out of time while it waits for the weekly limit", async () => {
    const fix = await setUp()
    await pass()
    await say(fix.id, "You've hit your weekly limit · resets Fri 12:00am")
    await pass()
    expect((await pause())?.resetsAt).toEqual(new Date("2026-12-25T00:00:00Z"))
    now = new Date("2026-12-25T00:02:00Z")
    await pass()
    await works(fix.id)
    await pass(5 * 60)
    expect(await read(fix.id)).toMatchObject({
      state: "session_running",
      attempts: 1,
    })
    expect(fakes.fixer.sessions.size).toBe(1)
  })

  it("believes the session's record when there are no words for it", async () => {
    const fix = await setUp()
    await pass()
    fakes.fixer.set((await read(fix.id)).sessionId!, {
      state: "turn_ended",
      limitedUntil: RESET.toISOString(),
      lastMessage: { text: "Reading the tests.", at: now.toISOString() },
    })
    await pass()
    expect((await read(fix.id)).state).toBe("queued")
    expect((await pause())?.resetsAt).toEqual(RESET)
  })

  describe("with work pushed, and no words for the limit", () => {
    const outOfUsage = async (id: string) =>
      Object.assign((await session(id)).poll, {
        limitedUntil: RESET.toISOString(),
      })

    it("opens the pull request, which needs no usage", async () => {
      const fix = await setUp()
      await pass()
      fakes.fixer.plan = plan(100)
      await pushed(fix)
      await outOfUsage(fix.id)
      await pass()
      expect((await read(fix.id)).state).toBe("pr_open")
      expect(await events(fix.id)).not.toContain(LIMIT.stopped)
      // Others wait all the same.
      expect((await pause())?.resetsAt).toEqual(RESET)
      expect((await session(fix.id)).messages).toEqual([])
    })

    it("waits where the branch has no changes", async () => {
      const fix = await setUp()
      await pass()
      await pushed(fix)
      fakes.forge.diffs.set(`${fix.repo.fullName}:claude/work`, {
        files: [],
        additions: 0,
        deletions: 0,
      })
      await outOfUsage(fix.id)
      await pass()
      expect(await read(fix.id)).toMatchObject({ state: "queued", attempts: 1 })
      expect(await events(fix.id)).toContain(LIMIT.stopped)
    })

    it("looks again where the forge does not answer", async () => {
      const fix = await setUp()
      await pass()
      await pushed(fix)
      await outOfUsage(fix.id)
      const { compare } = fakes.forge
      fakes.forge.compare = async () => ({
        ok: false,
        code: "UNAVAILABLE",
        message: "The forge did not answer.",
      })
      await pass()
      expect((await read(fix.id)).state).toBe("session_running")
      fakes.forge.compare = compare
      await pass()
      expect((await read(fix.id)).state).toBe("pr_open")
    })

    it("waits where it says that the limit stopped it", async () => {
      const fix = await setUp()
      await pass()
      await pushed(fix)
      await say(fix.id, HIT, "claude/work")
      await outOfUsage(fix.id)
      await pass()
      expect((await read(fix.id)).state).toBe("queued")
    })

    it("waits with a test that it did not say the result of", async () => {
      const fix = await setUp({ redGreen: true })
      await test.db.fixRun.update({
        where: { id: fix.id },
        data: { step: "reproduce" },
      })
      await pass()
      await pushed(fix)
      await outOfUsage(fix.id)
      await pass()
      expect(await read(fix.id)).toMatchObject({ state: "queued", attempts: 1 })
    })
  })

  it("takes a question for what it is, though the account is out of usage", async () => {
    const fix = await setUp()
    await pass()
    fakes.fixer.set((await read(fix.id)).sessionId!, {
      state: "turn_ended",
      limitedUntil: RESET.toISOString(),
      lastMessage: {
        text: withAsk("KAIDO-ABANDON: needs_person\nWhich one?"),
        at: now.toISOString(),
      },
    })
    await pass()
    expect((await read(fix.id)).state).toBe("paused")
    expect(await pause()).not.toBeNull()
  })

  it("leaves alone a session that went on by itself", async () => {
    const fix = await setUp()
    await pass()
    await say(fix.id, HIT)
    await pass()
    await works(fix.id)
    await until(at("18:43"))
    expect((await read(fix.id)).state).toBe("session_running")
    expect((await session(fix.id)).messages).toEqual([])
  })

  it("starts again when the session is lost", async () => {
    const fix = await setUp()
    await pass()
    await say(fix.id, HIT)
    await pass()
    const { sessionId } = await read(fix.id)
    fakes.fixer.sessions.get(sessionId!)!.poll = { state: "gone" }
    await until(at("18:46"))
    const after = await read(fix.id)
    expect(after.state).toBe("session_running")
    expect(after.sessionId).not.toBe(sessionId)
    expect(after.attempts).toBe(1)
  })

  it("holds a reproduction too", async () => {
    const fix = await setUp({ redGreen: true })
    await test.db.fixRun.update({
      where: { id: fix.id },
      data: { step: "reproduce" },
    })
    await pass()
    await say(fix.id, HIT)
    await pass()
    expect(await read(fix.id)).toMatchObject({
      state: "queued",
      step: "reproduce",
      attempts: 1,
    })
    await until(at("18:43"))
    expect((await read(fix.id)).state).toBe("session_running")
    expect((await session(fix.id)).messages).toHaveLength(1)
  })
})

describe("a start that is refused", () => {
  it("uses up no attempt, and is tried every 30 minutes with no reset time", async () => {
    const fix = await setUp()
    fakes.fixer.limit = "The API answered 429 (You've hit your limit)."
    await pass()
    expect(await read(fix.id)).toMatchObject({ state: "queued", attempts: 0 })
    expect(await pause()).toMatchObject({
      resetsAt: null,
      triesAt: at("17:01"),
    })
    await until(at("17:00"))
    expect((await pause())?.triesAt).toEqual(at("17:01"))
    await pass()
    expect((await pause())?.triesAt).toEqual(at("17:31"))
    await until(at("20:00"))
    expect(await read(fix.id)).toMatchObject({ state: "queued", attempts: 0 })
    // Said once, not every half hour.
    expect((await events(fix.id)).filter((e) => e === LIMIT.refused)).toEqual([
      LIMIT.refused,
    ])

    fakes.fixer.limit = null
    await until(at("20:02"))
    expect(await read(fix.id)).toMatchObject({
      state: "session_running",
      attempts: 1,
    })
    // The pause ends once the session has been at work for a while.
    expect(await pause()).toMatchObject({ trying: true })
    await until(at("20:06"))
    expect(await pause()).toBeNull()
  })
})

describe("several at once", () => {
  it("are one pause, and go on one after another", async () => {
    const fixes = [await setUp(), await setUp(), await setUp()]
    const waiting = await setUp()
    await test.db.fixRun.update({
      where: { id: waiting.id },
      data: { state: "cancelled" },
    })
    await pass()
    for (const fix of fixes) await say(fix.id, HIT)
    await pass()
    expect(await states(fixes)).toEqual(["queued", "queued", "queued"])
    await test.db.fixRun.update({
      where: { id: waiting.id },
      data: { state: "queued" },
    })
    await until(at("18:41"))
    expect(fakes.fixer.sessions.size).toBe(3)

    const all = [...fixes, waiting]
    const running = async () =>
      (await states(all)).filter((state) => state === "session_running").length
    // The first one alone, until it is seen to work.
    await until(at("18:42"))
    expect(await running()).toBe(1)
    for (const fix of fixes) await works(fix.id)
    await until(at("18:44"))
    expect(await running()).toBe(1)
    const counts = []
    for (let step = 0; step < 5; step++) {
      await pass()
      counts.push(await running())
    }
    for (let step = 1; step < counts.length; step++) {
      expect(counts[step]! - counts[step - 1]!).toBeLessThanOrEqual(1)
    }
    expect(counts.at(-1)).toBe(4)
    expect(fakes.fixer.sessions.size).toBe(4)

    // Once the queue is empty, starts are not spread any more.
    await pass()
    const later = [await setUp(), await setUp()]
    await pass()
    expect(await states(later)).toEqual(["session_running", "session_running"])
  })
})

describe("a reset that has passed", () => {
  it("and still refused: tried again every 30 minutes", async () => {
    const fix = await setUp()
    await pass()
    await say(fix.id, HIT)
    await pass()
    await until(at("18:42"))
    expect((await read(fix.id)).state).toBe("session_running")
    await say(fix.id, "You've hit your session limit")
    await pass()
    expect((await read(fix.id)).state).toBe("queued")
    expect(await pause()).toMatchObject({
      resetsAt: null,
      triesAt: at("19:13"),
    })
    await until(at("19:12"))
    expect((await session(fix.id)).messages).toHaveLength(1)
    await pass()
    expect((await session(fix.id)).messages).toHaveLength(2)
    expect((await read(fix.id)).attempts).toBe(1)
  })

  it("while Kaido was down: goes on at once", async () => {
    const fix = await setUp()
    await pass()
    await say(fix.id, HIT)
    // Nothing runs until long after the reset.
    now = at("21:00")
    await pass()
    await pass()
    expect((await read(fix.id)).state).toBe("session_running")
    expect((await session(fix.id)).messages).toHaveLength(1)
  })

  it("while Kaido was down during the pause: goes on at once", async () => {
    const fix = await setUp()
    await pass()
    await say(fix.id, HIT)
    await pass()
    now = at("21:00")
    await pass()
    expect((await read(fix.id)).state).toBe("session_running")
    expect(fakes.fixer.sessions.size).toBe(1)
  })
})

describe("the plan's own numbers", () => {
  it("stop new sessions a little before the limit, not those at work", async () => {
    const fix = await setUp()
    fakes.fixer.plan = plan(STOP_STARTING_AT - 1)
    await pass()
    expect((await read(fix.id)).state).toBe("session_running")

    fakes.fixer.plan = plan(STOP_STARTING_AT)
    const other = await setUp()
    await pass()
    expect(await read(other.id)).toMatchObject({ state: "queued", attempts: 0 })
    expect(await pause()).toMatchObject({ percent: 95, resetsAt: RESET })
    // The one at work finishes.
    await pushed(fix)
    await pass()
    expect((await read(fix.id)).state).toBe("pr_open")

    // Reset: the other one starts.
    fakes.fixer.plan = plan(3)
    await until(at("18:42"))
    expect((await read(other.id)).state).toBe("session_running")
    expect(await pause()).toBeNull()
  })

  it("count for the week as well", async () => {
    const fix = await setUp()
    fakes.fixer.plan = plan(57, 96)
    await pass()
    expect((await read(fix.id)).state).toBe("queued")
    expect((await pause())?.resetsAt).toEqual(new Date("2026-12-25T22:00:00Z"))
  })

  it("say when it resets, and that it works again without a try", async () => {
    const fixes = [await setUp(), await setUp()]
    await pass()
    fakes.fixer.plan = plan(100)
    for (const fix of fixes) await say(fix.id, "You've hit your session limit")
    await pass()
    expect((await pause())?.resetsAt).toEqual(RESET)
    fakes.fixer.plan = plan(0)
    await until(at("18:42"))
    expect(await pause()).toBeNull()
    await pass()
    expect(await states(fixes)).toEqual(["session_running", "session_running"])
  })

  it("hold nothing up where extra usage is paid for", async () => {
    const fix = await setUp()
    fakes.fixer.plan = plan(100, 40, { extra: true })
    await pass()
    expect((await read(fix.id)).state).toBe("session_running")
  })
})

describe("a session's own words", () => {
  const LIES = [
    "You've hit your limit · resets Jun 1, 3pm",
    "Usage limit reached is now shown in the footer.",
  ]
  it.each(LIES)("pause nothing while the plan has room: %s", async (text) => {
    const fix = await setUp()
    fakes.fixer.plan = plan(10)
    await pass()
    await say(fix.id, text)
    await pass()
    expect(await pause()).toBeNull()
    expect((await read(fix.id)).limitedAt).toBeNull()
  })

  it("never pause for months where the plan cannot be read", async () => {
    const fix = await setUp()
    await pass()
    await say(fix.id, LIES[0]!)
    await pass()
    expect(await pause()).toMatchObject({
      resetsAt: null,
      triesAt: at("17:02"),
    })
  })

  it("count once the reset they name has passed: the session goes on", async () => {
    const fix = await setUp()
    await pass()
    await say(fix.id, HIT)
    // Kaido was down until after the reset.
    now = at("21:00")
    fakes.fixer.plan = plan(3, 40, { resetsAt: at("23:40") })
    await pass()
    await pass()
    expect(await read(fix.id)).toMatchObject({
      state: "session_running",
      attempts: 1,
    })
    expect(fakes.fixer.sessions.size).toBe(1)
    expect((await session(fix.id)).messages).toHaveLength(1)
  })
})

describe("paid extra usage", () => {
  const rejected = { limitedUntil: RESET.toISOString() }

  it("lets finished work through, though the plan's limit is reached", async () => {
    const fix = await setUp()
    fakes.fixer.plan = plan(100, 40, { extra: true })
    await pass()
    await pushed(fix)
    const { sessionId } = await read(fix.id)
    Object.assign(fakes.fixer.sessions.get(sessionId!)!.poll, rejected)
    await pass()
    expect((await read(fix.id)).state).toBe("pr_open")
    expect(await pause()).toBeNull()
  })

  it("lets the queue go on beside a session with that record", async () => {
    const fix = await setUp()
    fakes.fixer.plan = plan(100, 40, { extra: true })
    await pass()
    fakes.fixer.set((await read(fix.id)).sessionId!, {
      state: "working",
      ...rejected,
    })
    await pass(5)
    const other = await setUp()
    await pass()
    expect((await read(other.id)).state).toBe("session_running")
    expect(await pause()).toBeNull()
  })
})

describe("by hand", () => {
  it("pauses the queue, lets sessions at work go on, and resumes", async () => {
    const fix = await setUp()
    await pass()
    const other = await setUp()
    expect(await press(fix, true)).toMatchObject({
      ok: true,
      pause: { reason: "person", by: admin.name },
    })
    await pass(59)
    await works(fix.id)
    expect((await read(other.id)).state).toBe("queued")
    await pushed(fix)
    await pass()
    expect((await read(fix.id)).state).toBe("pr_open")
    expect(await executeAction(getFixerStatus, ctx(fix), {})).toMatchObject({
      pause: { reason: "person" },
    })

    expect(await press(fix, false)).toMatchObject({ ok: true, pause: null })
    await pass()
    expect((await read(other.id)).state).toBe("session_running")
  })

  it("tries now, before the reset", async () => {
    const fix = await setUp()
    await pass()
    await say(fix.id, HIT)
    await pass()
    expect(await press(fix, false)).toMatchObject({
      ok: true,
      pause: { trying: true },
    })
    await pass()
    expect((await read(fix.id)).state).toBe("session_running")
    // Refused again: back to the reset it names.
    await say(fix.id, HIT)
    await pass()
    expect((await read(fix.id)).state).toBe("queued")
    expect((await pause())?.resetsAt).toEqual(RESET)
  })

  it("says so when the plan has nothing left, and uses what little is", async () => {
    const fix = await setUp()
    fakes.fixer.plan = plan(97)
    await pass()
    fakes.fixer.plan = plan(100)
    const refused = await press(fix, false)
    expect(refused).toMatchObject({ ok: false, code: "CONFLICT" })
    expect(refused).toHaveProperty("message", LIMIT.still(RESET))
    expect((await read(fix.id)).state).toBe("queued")

    fakes.fixer.plan = plan(97)
    expect(await press(fix, false)).toMatchObject({ ok: true })
    await pass()
    expect((await read(fix.id)).state).toBe("session_running")
  })

  it("tries again after a sign-in with another account", async () => {
    const fix = await setUp()
    await pass()
    await say(fix.id, HIT)
    await pass()
    await finishFixerLogin(test.db, "good-code", now)
    await pass()
    expect((await read(fix.id)).state).toBe("session_running")
  })

  it("ends by itself when nothing is left in the queue", async () => {
    const fix = await setUp()
    fakes.fixer.limit = "You've hit your limit"
    await pass()
    await test.db.fixRun.deleteMany({ where: { id: fix.id } })
    await until(at("17:02"))
    expect(await pause()).toBeNull()
  })
})

describe("what people write during the pause", () => {
  it("is kept, and goes in with the message that wakes the session", async () => {
    const fix = await setUp()
    await pass()
    await say(fix.id, HIT)
    await pass()
    const result = await executeAction(commentToFixer, ctx(fix), {
      number: fix.issue.number,
      text: "Keep the old column.",
    })
    expect(result).toMatchObject({ ok: true })
    await until(at("18:41"))
    expect((await session(fix.id)).messages).toEqual([])
    await pass()
    await pass()
    const { messages } = await session(fix.id)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain(LIMIT.words)
    expect(messages[0]).toContain("Keep the old column.")
  })

  it("is not lost when the session refuses it for the limit", async () => {
    const fix = await setUp()
    await pass()
    await works(fix.id)
    fakes.fixer.limit = "You've hit your session limit"
    await executeAction(commentToFixer, ctx(fix), {
      number: fix.issue.number,
      text: "Keep the old column.",
    })
    expect(await test.db.fixerDelivery.count()).toBe(0)
    await say(fix.id, HIT)
    await pass()
    fakes.fixer.limit = null
    await until(at("18:42"))
    expect((await session(fix.id)).messages).toHaveLength(1)
    expect((await session(fix.id)).messages[0]).toContain("Keep the old column")
  })

  it("answers a question, which goes on after the pause", async () => {
    const fix = await setUp()
    await pass()
    await say(fix.id, withAsk("KAIDO-ABANDON: needs_person\nWhich one?"))
    await pass()
    await press(fix, true)
    expect(
      await executeAction(setVerdict, ctx(fix), {
        number: fix.issue.number,
        decision: { kind: "fix", repoId: fix.repo.id },
        notes: "The first.",
      }),
    ).toMatchObject({ ok: true })
    await pass(60)
    expect((await read(fix.id)).state).toBe("queued")
    await press(fix, false)
    await pass()
    const { messages } = await session(fix.id)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain("The first.")
    expect(messages[0]).not.toContain(LIMIT.words)
  })
})

describe("a pull request run", () => {
  const bench = pullBench(
    () => test,
    () => fakes,
  )
  const care = async (orgId: string) => {
    const result = await startPullCare(test.db, {
      orgId,
      trigger: "schedule",
      now,
    })
    if (!result.ok) throw new Error(result.message)
  }
  async function working() {
    const repo = await bench.repo()
    bench.open(repo.fullName, 1)
    await care(repo.orgId)
    await pass()
    return repo
  }

  it.each([
    ["the same session goes on", false],
    ["a merge stays wanted", true],
  ])("is held at the limit, and %s", async (_, merge) => {
    const repo = await working()
    // As a press of Merge leaves it: without a name it would be a verdict.
    await test.db.pullRun.updateMany({
      data: { merge, mergeBy: merge ? "Kim" : null },
    })
    const before = await bench.run(repo.id)
    expect(before.state).toBe("running")
    fakes.fixer.set(before.sessionId!, {
      state: "turn_ended",
      lastMessage: { text: HIT, at: now.toISOString() },
    })
    await pass()
    expect(await bench.run(repo.id)).toMatchObject({
      state: "queued",
      attempts: 1,
      outcome: null,
    })
    await until(at("18:42"))
    expect(await bench.run(repo.id)).toMatchObject({
      state: "running",
      sessionId: before.sessionId,
      attempts: 1,
    })
    const { messages } = fakes.fixer.sessions.get(before.sessionId!)!
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain(LIMIT.words)
    // Its old words do not count again.
    await pass()
    expect((await bench.run(repo.id)).state).toBe("running")
    await bench.push(repo.id)
    fakes.fixer.sessions.get(before.sessionId!)!.poll.lastMessage = {
      text: "Pushed.",
      at: now.toISOString(),
    }
    await pass()
    expect((await bench.run(repo.id)).state).toBe("checking")
    expect(await pause()).toBeNull()
    for (let minute = 0; minute < 3; minute++) await pass()
    expect((await bench.run(repo.id)).state).toBe(merge ? "merged" : "passed")
  })

  it.each([
    ["is checked where it pushed", true, "checking"],
    ["is held where it did not", false, "queued"],
  ])("without words for the limit %s", async (_, pushes, state) => {
    const repo = await working()
    const { sessionId } = await bench.run(repo.id)
    fakes.fixer.set(sessionId!, { state: "turn_ended" })
    if (pushes) await bench.push(repo.id)
    Object.assign(fakes.fixer.sessions.get(sessionId!)!.poll, {
      limitedUntil: RESET.toISOString(),
      lastMessage: { text: "Done.", at: now.toISOString() },
    })
    await pass()
    expect((await bench.run(repo.id)).state).toBe(state)
    expect((await pause())?.resetsAt).toEqual(RESET)
  })

  it("gives up a session it cannot read, and frees its repository", async () => {
    const repo = await working()
    const { sessionId } = await bench.run(repo.id)
    fakes.fixer.set(sessionId!, {
      state: "turn_ended",
      lastMessage: { text: HIT, at: now.toISOString() },
    })
    await pass()
    const { poll } = fakes.fixer
    fakes.fixer.poll = async (id) =>
      id === sessionId
        ? { ok: false, code: "UNAVAILABLE", message: "It cannot be read." }
        : poll(id)
    await until(at("18:50"))
    expect(await bench.run(repo.id)).toMatchObject({
      state: "queued",
      sessionId,
    })
    await until(at("18:56"))
    const after = await bench.run(repo.id)
    expect(after).toMatchObject({ state: "running", attempts: 1 })
    expect(after.sessionId).not.toBe(sessionId)
    expect(fakes.fixer.sessions.get(sessionId!)).toMatchObject({
      stopped: true,
      archived: true,
    })
  })

  it("is never at work in two sessions", async () => {
    const repo = await working()
    const { id, sessionId } = await bench.run(repo.id)
    // Kaido stopped while it sent the session on.
    await test.db.pullRun.update({ where: { id }, data: { state: "starting" } })
    await pass()
    const after = await bench.run(repo.id)
    expect(after.state).toBe("running")
    expect(after.sessionId).not.toBe(sessionId)
    expect(fakes.fixer.sessions.get(sessionId!)).toMatchObject({
      stopped: true,
      archived: true,
    })
  })

  it("does not go on where somebody pushed in the meantime", async () => {
    const repo = await working()
    const { sessionId } = await bench.run(repo.id)
    fakes.fixer.set(sessionId!, {
      state: "turn_ended",
      lastMessage: { text: HIT, at: now.toISOString() },
    })
    await pass()
    fakes.forge.heads.set(`${repo.fullName}:topic-1`, "sha:somebody")
    await until(at("18:43"))
    expect((await bench.run(repo.id)).state).toBe("stopped")
    expect(fakes.fixer.sessions.get(sessionId!)).toMatchObject({
      messages: [],
      archived: true,
    })
  })

  it("does not start while paused, without using up an attempt", async () => {
    fakes.fixer.limit = "You've hit your limit"
    const repo = await working()
    await pass()
    expect(await bench.run(repo.id)).toMatchObject({
      state: "queued",
      attempts: 0,
    })
    expect(fakes.fixer.sessions.size).toBe(0)
  })

  it("that a person wants merged, and is green by now, needs no session", async () => {
    fakes.fixer.limit = "You've hit your limit"
    const repo = await working()
    await test.db.pullRun.updateMany({
      where: { repoId: repo.id },
      data: { merge: true },
    })
    await pass()
    expect((await bench.run(repo.id)).state).toBe("queued")
    fakes.forge.checks.set("sha:topic-1", [ciCheck("passed")])
    await pass()
    expect((await bench.run(repo.id)).state).toBe("checking")
    expect(await pause()).not.toBeNull()
  })
})
