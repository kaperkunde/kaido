import { fail } from "@kaperkunde/next-kit"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import { requestMerge } from "@/lib/core/pulls/merge"
import { hashToken } from "@/lib/core/security/tokens"
import { resetEnv } from "@/lib/env"
import type { AskAction } from "@/lib/core/contracts/ask"
import { ASK, askLine } from "@/test/ask"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeApp, makeIssue, makeRepo } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { pullBench } from "@/test/pulls"
import { askKeyCall, codeIn, keyFor } from "@/test/run-key"

import { ASK_CALLS_MAX, handleAsk } from "./ask-call"
import { addFixerComment } from "./comments"
import { stopFixRun } from "./control"
import { queueFixRun } from "./queue"
import { scrub } from "./scrub"
import { tick } from "./tick"

/** A session that asks a person by a call. */

let test: TestDb
let fakes: ReturnType<typeof useFakes>
let now: Date
const url = process.env.KAIDO_URL

const setUrl = (value: string | undefined) => {
  process.env.KAIDO_URL = value
  resetEnv()
}

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  fakes = useFakes()
  now = new Date()
  setUrl("https://kaido.example")
  await test.db.fixRun.deleteMany()
  await test.db.pullRun.deleteMany()
  // With it goes the pause for the usage limit.
  await test.db.fixerConnection.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})
afterEach(() => setUrl(url))

async function pass(minutes = 1) {
  now = new Date(now.getTime() + minutes * 60_000)
  await tick(test.db, now)
}

const read = (id: string) => test.db.fixRun.findUniqueOrThrow({ where: { id } })
const session = async (id: string) =>
  fakes.fixer.sessions.get((await read(id)).sessionId!)!
const keyIn = (task: string) => keyFor(test.db, task)

/** A fix whose session is at work, and the key in its task. */
async function running() {
  const app = await makeApp(test.db)
  const repo = await makeRepo(test.db, { appId: app.id })
  const issue = await makeIssue(test.db, {
    appId: app.id,
    status: "fix_running",
  })
  const queued = await queueFixRun(test.db, {
    issueId: issue.id,
    repoId: repo.id,
  })
  if (!queued.ok) throw new Error(queued.message)
  await pass()
  const { id } = queued.fixRun
  const { task } = (await session(id)).run
  return { id, issue, repo, task, key: (await keyIn(task))! }
}

let caller = 0
async function call(key: string | undefined, body: unknown = ASK) {
  const answer = await handleAsk(
    test.db,
    new Request("https://kaido.example/api/v1/ask", {
      method: "POST",
      headers: {
        ...(key ? { authorization: `Bearer ${key}` } : {}),
        "x-forwarded-for": `192.0.2.${(caller++ % 250) + 1}`,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  )
  const said = (await answer.json()) as { detail?: string; asked?: boolean }
  return { status: answer.status, detail: said.detail ?? "", said }
}

/** The session ends its turn with these words. */
async function say(id: string, text: string, branch?: string) {
  fakes.fixer.set((await read(id)).sessionId!, {
    state: "turn_ended",
    branch,
    lastMessage: { text, at: new Date(now.getTime() + 1000).toISOString() },
  })
  await pass()
}

const cards = (issueId: string) =>
  test.db.verdict.findMany({ where: { issueId, state: "awaiting_review" } })
const NEEDS = "KAIDO-ABANDON: needs_person"

describe("the key", () => {
  it("is in no task, whose code is nowhere in what is stored", async () => {
    const { id, key, task } = await running()
    const code = codeIn(task)!
    expect(task).not.toContain("kd_ask_")
    expect(task).toContain("https://kaido.example/api/v1/docs/<topic>")
    const run = await read(id)
    expect(run.taskText).toBe(task.replaceAll(code, "[a code for this run]"))
    const row = await test.db.askKey.findUniqueOrThrow({
      where: { fixRunId: id },
    })
    expect(row.keyHash).toBe(hashToken(key))
    expect(JSON.stringify([run, row])).not.toContain(key)
    expect(JSON.stringify([run, row])).not.toContain(code)
    for (const secret of [key, code]) {
      expect(scrub(`I used ${secret} for it`)).toBe("I used [redacted] for it")
    }
  })

  it("is given once for a code, and only while that is new", async () => {
    const { id, key, task } = await running()
    expect((await askKeyCall(test.db, codeIn(task))).status).toBe(401)
    expect((await askKeyCall(test.db)).status).toBe(401)
    expect((await call(key)).status).toBe(200)
    // A code is no key, and an old one is nothing.
    const { text: code } = await askKeyCall(test.db, key)
    await test.db.askKey.update({
      where: { fixRunId: id },
      data: { codeUntil: new Date(Date.now() - 1000) },
    })
    expect((await askKeyCall(test.db, code)).status).toBe(401)
    expect((await call(key)).status).toBe(200)
  })

  it("is given to one of two that ask at once", async () => {
    const { key } = await running()
    const { text: code } = await askKeyCall(test.db, key)
    const both = await Promise.all([
      askKeyCall(test.db, code),
      askKeyCall(test.db, code),
    ])
    expect(both.map(({ status }) => status).sort()).toEqual([200, 401])
  })

  it("is renewed by the message that sends a session on", async () => {
    const { id, key, issue } = await running()
    await say(id, `${NEEDS}\nI need you.\n${askLine()}`)
    // Nothing is given out while no session is at work.
    expect((await askKeyCall(test.db, key)).status).toBe(401)
    await addFixerComment(test.db, {
      issueId: issue.id,
      body: "Take the first.",
      by: { userId: null, name: "Sam" },
      now,
    })
    await pass()
    const { messages } = await session(id)
    const next = await keyFor(test.db, messages.at(-1)!)
    expect(next).toBeDefined()
    expect((await call(key)).status).toBe(401)
    expect((await call(next)).status).toBe(200)
  })

  it("is not made where the call would not go over https", async () => {
    setUrl("http://localhost:3000")
    const { id, task } = await running()
    expect(codeIn(task)).toBeUndefined()
    expect(task).toContain("KAIDO-ASK:")
    expect(await test.db.askKey.count({ where: { fixRunId: id } })).toBe(0)
  })

  it("is not given to a session that only reproduces", async () => {
    const app = await makeApp(test.db)
    const repo = await makeRepo(test.db, { appId: app.id })
    const issue = await makeIssue(test.db, { appId: app.id })
    const queued = await queueFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
      reproduceOnly: true,
    })
    if (!queued.ok) throw new Error(queued.message)
    await pass()
    const { task } = (await session(queued.fixRun.id)).run
    expect(task).toContain("KAIDO-REPRODUCED")
    expect(codeIn(task)).toBeUndefined()
  })

  it("asks for its own run only", async () => {
    const one = await running()
    const two = await running()
    expect((await call(one.key)).status).toBe(200)
    await say(two.id, `${NEEDS}\nI need you.\n${askLine()}`)
    await say(one.id, `${NEEDS}\nThe export needs a choice.`)
    const other = { ...ASK, question: "Something else?" }
    expect((await call(one.key, other)).status).toBe(409)
    const [card] = await cards(two.issue.id)
    expect(card?.ask).toEqual(ASK)
    const rows = await test.db.askKey.findMany({
      where: { fixRunId: two.id },
    })
    expect(rows.map((row) => row.asked)).toEqual([null])
  })

  it("is refused when it is wrong, missing or of another kind", async () => {
    await running()
    for (const key of [undefined, "kd_ask_wrong", "kd_live_wrong"]) {
      expect((await call(key)).status).toBe(401)
    }
  })

  it("ends with the run", async () => {
    const { id, key } = await running()
    expect((await stopFixRun(test.db, id, "Sam", now)).ok).toBe(true)
    expect((await call(key)).status).toBe(401)
    expect(await test.db.askKey.count({ where: { fixRunId: id } })).toBe(0)
  })

  it("ends with its session, when a new one starts", async () => {
    const { id, key } = await running()
    await say(id, "I give up.")
    await pass()
    const next = await keyIn((await session(id)).run.task)
    expect(next).toBeDefined()
    expect(next).not.toBe(key)
    expect((await call(key)).status).toBe(401)
    expect((await call(next)).status).toBe(200)
  })
})

describe("the form", () => {
  it("names every field that is missing or wrong", async () => {
    const { key, id } = await running()
    const empty = await call(key, {})
    expect(empty.status).toBe(400)
    for (const field of ["summary", "question", "recommended"]) {
      expect(empty.detail).toContain(`${field}: is missing`)
    }
    const wrong = await call(key, {
      ...ASK,
      summary: "x".repeat(401),
      recommended: { action: "comment" },
      options: [
        { action: "hold" },
        { action: "merge" },
        { action: "comment" },
        "no",
      ],
    })
    expect(wrong.status).toBe(400)
    for (const field of [
      "summary: ",
      "recommended.answer: is required",
      "options: at most 3",
      "options.1.action: must be one of",
      "options.2.answer: is required",
      "options.3: is not an object",
    ]) {
      expect(wrong.detail).toContain(field)
    }
    expect((await call(key, "{no")).detail).toContain("not valid JSON")
    expect((await call(key, [])).detail).toContain("not a JSON object")
    expect((await call(key, "x".repeat(70_000))).status).toBe(413)
    const row = await test.db.askKey.findUniqueOrThrow({
      where: { fixRunId: id },
    })
    expect(row.asked).toBeNull()
  })

  it("is refused where it could not be kept whole", async () => {
    const { key } = await running()
    const long = "\\".repeat(400)
    const ask = { ...ASK, summary: long, why: long, done: long }
    const tooLong = {
      ...ask,
      options: [1, 2, 3].map((n) => ({
        action: "comment" as AskAction,
        answer: `${n}`,
        then: "\\".repeat(300),
      })),
    }
    expect((await call(key, tooLong)).detail).toContain("too long")
  })

  it("is not taken more often than the limit", async () => {
    const { key, id } = await running()
    for (let n = 0; n < ASK_CALLS_MAX - 1; n++) {
      expect((await call(key, {})).status).toBe(400)
    }
    expect((await call(key)).status).toBe(200)
    const refused = await call(key, { ...ASK, question: "Another?" })
    expect(refused.status).toBe(429)
    expect(refused.detail).toContain("last message")
    await say(id, `${NEEDS}\nIt needs a choice.`)
    expect((await read(id)).abandonNote).toContain(ASK.question)
  })
})

describe("a question by a call", () => {
  it("waits for the end of the turn, and becomes one card", async () => {
    const { id, key, issue } = await running()
    expect((await call(key)).said.asked).toBe(true)
    await pass()
    expect((await read(id)).state).toBe("session_running")
    expect(await cards(issue.id)).toHaveLength(0)

    await say(id, `${NEEDS}\nThe export needs a choice.`)
    expect(await read(id)).toMatchObject({
      state: "paused",
      abandonNote: `The export needs a choice.\n${askLine()}`,
    })
    const rows = await cards(issue.id)
    expect(rows.map((row) => row.ask)).toEqual([ASK])
    expect((await session(id)).messages).toEqual([])
  })

  it.each([
    ["only the first line", NEEDS],
    ["words of its own", "I asked the team."],
  ])("counts when the session ends with %s", async (_, words) => {
    const { id, key, issue } = await running()
    await call(key)
    await say(id, words)
    expect((await read(id)).state).toBe("paused")
    expect((await cards(issue.id)).map((row) => row.ask)).toEqual([ASK])
  })

  it("gives one card when it is asked again in the last message", async () => {
    const { id, key, issue } = await running()
    await call(key)
    const again = { ...ASK, question: "May it go on now?" }
    await say(id, `${NEEDS}\nIt needs a choice.\n${askLine(again)}`)
    expect((await cards(issue.id)).map((row) => row.ask)).toEqual([again])
    expect((await read(id)).abandonNote?.match(/KAIDO-ASK:/g)).toHaveLength(1)
  })

  it("counts over a form in the last message that is not whole", async () => {
    const { id, key, issue } = await running()
    await call(key)
    await say(id, `${NEEDS}\nA choice.\n${askLine({ question: "Hm?" })}`)
    expect((await cards(issue.id)).map((row) => row.ask)).toEqual([ASK])
    expect((await session(id)).messages).toEqual([])
  })

  it("is dropped when the session ends in another way", async () => {
    const { id, key, issue } = await running()
    await call(key)
    await say(id, "KAIDO-ABANDON: already_fixed\nIt is in main.")
    expect((await read(id)).abandonReason).toBe("already_fixed")
    expect(await cards(issue.id)).toHaveLength(0)
  })

  it("is not taken for the end where the usage limit stopped it", async () => {
    const { id, key } = await running()
    await call(key)
    // Ahead of the clock, whenever this runs: one that has passed goes on.
    const hour = (now.getUTCHours() + 2) % 24
    const at = `${hour % 12 || 12}${hour < 12 ? "am" : "pm"}`
    await say(id, `You've hit your limit · resets ${at} (UTC)`)
    expect(await read(id)).toMatchObject({ state: "queued", abandonNote: null })
  })

  it("is over once it was answered", async () => {
    const { id, key, issue } = await running()
    const admin = await makeAdmin(test.db)
    await call(key)
    await say(id, `${NEEDS}\nThe export needs a choice.`)
    const commented = await addFixerComment(test.db, {
      issueId: issue.id,
      body: "Yes, go on",
      by: { userId: admin.id, name: admin.name },
      now,
    })
    expect(commented).toMatchObject({ ok: true })
    await pass()
    expect((await read(id)).state).toBe("session_running")
    const row = await test.db.askKey.findUniqueOrThrow({
      where: { fixRunId: id },
    })
    expect(row).toMatchObject({ asked: null, calls: 0 })
    expect((await call(key)).status).toBe(200)
  })
})

describe("a fix that asked by a call and has a branch", () => {
  const BRANCH = "claude/export"
  /** Minutes from now that the branch was last pushed. */
  function push(repo: string, minutes: number) {
    fakes.forge.branches.add(`${repo}:${BRANCH}`)
    fakes.forge.pushedAt.set(
      `${repo}:${BRANCH}`,
      new Date(Date.now() + minutes * 60_000),
    )
  }

  it("is done when it pushed after that and ends in free words", async () => {
    const { id, key, issue, repo } = await running()
    await call(key)
    push(repo.fullName, 1)
    await say(id, "I solved it myself.", BRANCH)
    expect(await read(id)).toMatchObject({ branch: BRANCH, abandonNote: null })
    expect((await read(id)).state).not.toBe("paused")
    expect(await cards(issue.id)).toHaveLength(0)
  })

  it.each([
    ["pushed before it asked", -1, "I asked the team."],
    ["still needs a person", 1, `${NEEDS}\nIt needs a choice.`],
    ["asks again in free words", 1, `Pushed.\n${askLine()}`],
  ])("waits when it %s", async (_, minutes, words) => {
    const { id, key, issue, repo } = await running()
    await call(key)
    push(repo.fullName, minutes)
    await say(id, words, BRANCH)
    expect((await read(id)).state).toBe("paused")
    expect((await cards(issue.id)).map((row) => row.ask)).toEqual([ASK])
  })

  it("waits when what it pushed has no changes", async () => {
    const { id, key, repo } = await running()
    await call(key)
    push(repo.fullName, 1)
    fakes.forge.diffs.set(`${repo.fullName}:${BRANCH}`, {
      files: [],
      additions: 0,
      deletions: 0,
    })
    await say(id, "I asked the team.", BRANCH)
    expect((await read(id)).state).toBe("paused")
  })

  it("is looked at again when the forge does not answer", async () => {
    const { id, key, repo } = await running()
    await call(key)
    push(repo.fullName, 1)
    const { readLastPush } = fakes.forge
    fakes.forge.readLastPush = async () => fail("UNAVAILABLE", "No answer.")
    await say(id, "I solved it myself.", BRANCH)
    expect(await read(id)).toMatchObject({
      state: "session_running",
      error: "No answer.",
    })
    fakes.forge.readLastPush = readLastPush
    await pass()
    expect(await read(id)).toMatchObject({ branch: BRANCH, abandonNote: null })
  })
})

describe("without a call", () => {
  it("takes the form from the last message", async () => {
    const { id, issue } = await running()
    await say(id, `${NEEDS}\nThe export needs a choice.\n${askLine()}`)
    expect((await cards(issue.id)).map((row) => row.ask)).toEqual([ASK])
  })

  it("sends a form that is not whole back, and takes the call then", async () => {
    const { id, key, issue } = await running()
    await say(id, `${NEEDS}\nThe export needs a choice.\nWhat now?`)
    expect((await session(id)).messages).toHaveLength(1)
    expect((await call(key)).status).toBe(200)
    await say(id, "Sent.")
    expect((await read(id)).abandonNote).toBe(
      `The export needs a choice.\nWhat now?\n${askLine()}`,
    )
    expect((await cards(issue.id)).map((row) => row.ask)).toEqual([ASK])
  })
})

describe("a session on a pull request", () => {
  const bench = pullBench(
    () => test,
    () => fakes,
  )
  const PULL = {
    summary: "The runner needs a new key.",
    question: "Renew the key?",
    recommended: { action: "fix" },
    options: [],
  }

  async function atWork() {
    bench.reset()
    const repo = await bench.repo()
    bench.open(repo.fullName, 1)
    const pressed = await requestMerge(test.db, {
      orgId: repo.orgId,
      repoId: repo.id,
      number: 1,
      head: "sha:topic-1",
      base: "main",
      fix: true,
      acceptNoChecks: false,
      by: "Sam",
      mcp: false,
      now: bench.now(),
    })
    expect(pressed).toMatchObject({ ok: true })
    await bench.pass()
    const run = await bench.run(repo.id)
    const key = await keyIn(fakes.fixer.sessions.get(run.sessionId!)!.run.task)
    return { repo, run, key }
  }

  it.each([
    ["pushed after that", 1, "Solved it.", true],
    ["pushed before that", -1, "I asked the team.", false],
    ["still needs a person", 1, `${NEEDS}\nThe key has expired.`, false],
  ])("that asked and %s", async (_, minutes, said, taken) => {
    const { repo, key } = await atWork()
    expect((await call(key, PULL)).status).toBe(200)
    const { branch, sha } = await bench.push(repo.id, { said })
    fakes.forge.pushedAt.set(
      `${repo.fullName}:${branch}`,
      new Date(Date.now() + minutes * 60_000),
    )
    await bench.pass()
    expect(bench.calls("advanceBranch")).toHaveLength(taken ? 1 : 0)
    const run = await bench.run(repo.id)
    expect(run.ask).toEqual(taken ? null : PULL)
    expect(run.headSha === sha).toBe(taken)
  })

  it("that asked and pushed nothing waits for a person", async () => {
    const { repo, run, key } = await atWork()
    await call(key, PULL)
    fakes.fixer.set(run.sessionId!, {
      state: "turn_ended",
      lastMessage: { text: "I asked the team." },
    })
    await bench.pass()
    expect((await bench.run(repo.id)).ask).toEqual(PULL)
  })

  it("gets a new key when it is sent on after the usage limit", async () => {
    const { repo, run, key } = await atWork()
    fakes.fixer.set(run.sessionId!, {
      state: "turn_ended",
      limitedUntil: new Date(bench.now().getTime() + 5 * 60_000).toISOString(),
      lastMessage: { text: "You've hit your limit." },
    })
    await bench.pass()
    expect((await bench.run(repo.id)).limitedAt).not.toBeNull()
    await bench.pass(30)
    const { messages } = fakes.fixer.sessions.get(run.sessionId!)!
    expect(messages).toHaveLength(1)
    const next = await keyFor(test.db, messages[0]!)
    expect((await call(key, PULL)).status).toBe(401)
    expect((await call(next, PULL)).status).toBe(200)
  })

  it("asks with its own key and its own choices", async () => {
    const { repo, run, key } = await atWork()
    expect(key).toBeDefined()
    expect(JSON.stringify(run)).not.toContain(key)

    expect((await call(key)).detail).toContain("recommended.action")
    expect((await call(key, PULL)).status).toBe(200)
    fakes.fixer.set(run.sessionId!, {
      state: "turn_ended",
      lastMessage: { text: `${NEEDS}\nThe key has expired.` },
    })
    await bench.pass()
    expect(await bench.run(repo.id)).toMatchObject({
      state: "checking",
      blockedOn: "The key has expired.",
      ask: PULL,
    })
    expect((await call(key, PULL)).status).toBe(409)
  })
})
