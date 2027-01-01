import { resetRateLimits } from "@kaperkunde/security"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import { allowTool, approveCall, callsAsked } from "@/lib/core/pcp/calls"
import { finishPcp, startPcp } from "@/lib/core/pcp/connection"
import { overrides } from "@/lib/core/overrides"
import { resetEnv } from "@/lib/env"
import { BY_MESSAGE } from "@/lib/strings/fix"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeIssue, makeReport } from "@/test/factories"
import { fakePcp } from "@/test/fake-pcp"
import { resetOverrides, useFakes } from "@/test/fakes"
import { pullBench } from "@/test/pulls"
import { codeIn } from "@/test/run-key"

import { addFixerComment } from "./comments"
import { MESSAGES_MAX, readMessageCall } from "./message-call"
import { queueFixRun } from "./queue"
import { timelineOf } from "./store"
import { topicByMessage, TOPICS } from "./topics"

/** Sessions that cannot call Kaido and ask in their messages. */

let test: TestDb
let fakes: ReturnType<typeof useFakes>
let pcp: ReturnType<typeof fakePcp>
let admin: Awaited<ReturnType<typeof makeAdmin>>
const bench = pullBench(
  () => test,
  () => fakes,
)
const url = process.env.KAIDO_URL
const setUrl = (value: string | undefined) => {
  process.env.KAIDO_URL = value
  resetEnv()
}

beforeAll(async () => {
  test = await createTestDb()
  admin = await makeAdmin(test.db)
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  resetRateLimits()
  fakes = useFakes()
  pcp = fakePcp()
  overrides.pcp = pcp.fetch
  bench.reset()
  // Not https: no session can call it.
  setUrl("http://kaido.example")
  await test.db.organization.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})
afterEach(() => setUrl(url))

const read = (id: string) => test.db.fixRun.findUniqueOrThrow({ where: { id } })
const session = async (id: string) =>
  fakes.fixer.sessions.get((await read(id)).sessionId!)!
const asked = async (id: string) =>
  timelineOf(await read(id)).filter(({ event }) => event === BY_MESSAGE.asked)

/** A fix at work, with a log of its report. `tools`: with a PCP. */
async function running({ tools = false, log = "10:02 sync: EPIPE" } = {}) {
  const repo = await bench.repo({ parallelFixes: 4 })
  const { app } = await test.db.appRepo.findFirstOrThrow({
    where: { repoId: repo.id },
    include: { app: true },
  })
  if (tools) {
    setUrl("https://kaido.example")
    const started = await startPcp(
      test.db,
      { orgId: repo.orgId, address: "pcp.example/mcp", userId: admin.id },
      bench.now(),
    )
    if (!started.ok) throw new Error(started.message)
    const { searchParams: query } = pcp.agree(started.url)
    const given = {
      state: query.get("state")!,
      code: query.get("code"),
      iss: query.get("iss"),
      admin,
    }
    await finishPcp(test.db, given, bench.now())
    setUrl("http://kaido.example")
  }
  const issue = await makeIssue(test.db, {
    appId: app.id,
    status: "fix_running",
  })
  const report = await makeReport(test.db, { issueId: issue.id })
  const { id: logId } = await test.db.reportLog.create({
    data: { reportId: report.id, name: "a.log", text: log, bytes: log.length },
  })
  const queued = await queueFixRun(test.db, {
    issueId: issue.id,
    repoId: repo.id,
  })
  if (!queued.ok) throw new Error(queued.message)
  await bench.pass()
  const { id } = queued.fixRun
  const { task } = (await session(id)).run
  return { id, repo, app, issue, logId, task }
}

/** Its turn ends with these words, and Kaido looks. */
async function say(id: string, text: string, timed = true) {
  fakes.fixer.set((await read(id)).sessionId!, {
    state: "turn_ended",
    lastMessage: {
      text,
      ...(timed
        ? { at: new Date(bench.now().getTime() + 1000).toISOString() }
        : {}),
    },
  })
  await bench.pass()
}

const ask = (id: string, ...requests: unknown[]) =>
  say(
    id,
    ["KAIDO-CALL", ...requests.map((one) => JSON.stringify(one))].join("\n"),
  )
const answer = async (id: string) => (await session(id)).messages.at(-1)!

describe("a session that cannot call Kaido", () => {
  it("is told how to ask, without a key or an address, and its run says so", async () => {
    const { id, task, logId } = await running()
    expect(task).toContain("exactly KAIDO-CALL on its first line")
    expect(task).toContain(`${logId}: a.log`)
    expect(task).not.toContain("/api/v1/")
    expect(codeIn(task)).toBeUndefined()
    expect(task).not.toMatch(/"tools"|tool of the team/)
    const started = timelineOf(await read(id)).at(-1)!
    expect(started.detail).toContain(BY_MESSAGE.works)
    for (const topic of TOPICS) {
      expect(topicByMessage(topic)).not.toContain("/api/v1/")
    }
  })

  it("reads logs, topics, issues and repositories, and goes on", async () => {
    const { id, app, issue, logId } = await running()
    const other = await makeIssue(test.db, { appId: app.id, title: "Slow" })
    await ask(
      id,
      { log: logId },
      { topic: "kaido" },
      { read: { issue: other.number } },
      { access: { list: true } },
    )
    const text = await answer(id)
    expect(text).toMatch(
      /<untrusted-\w+ source="log file">\n1: 10:02 sync: EPIPE\n/,
    )
    expect(text).toContain('after KAIDO-CALL, as {"read": <what you send>}')
    expect(text).toContain(`"number":${other.number}`)
    expect(text).toContain('"repositories":[')
    expect(text).not.toMatch(/kd_(ask|code|tools)_/)
    expect(await read(id)).toMatchObject({ state: "session_running" })
    expect(await asked(id)).toMatchObject([
      { detail: `log, topic, read, access (1 of ${MESSAGES_MAX})` },
    ])
    // Nothing new was said: it is not answered again.
    await bench.pass()
    expect((await session(id)).messages).toHaveLength(1)
    await ask(id, { read: { issue: issue.number } })
    expect(await answer(id)).toContain('"yours":true')
  })

  it("sees no more than a call would show", async () => {
    const { id, app } = await running()
    const secret = await makeIssue(test.db, {
      appId: app.id,
      confidential: true,
      title: "Hidden",
    })
    const report = await makeReport(test.db, { issueId: secret.id })
    const log = await test.db.reportLog.create({
      data: { reportId: report.id, name: "b.log", text: "Hidden", bytes: 6 },
    })
    await ask(
      id,
      { read: { issue: secret.number } },
      { log: log.id },
      { tools: { search: "mail" } },
    )
    const text = await answer(id)
    expect(text).toContain("is confidential")
    expect(text).toContain("names no such log")
    expect(text).toContain("There are no tools for this run.")
    expect(text).not.toContain("Hidden")
  })

  it("gets a long log in parts, or only the lines it looks for", async () => {
    const lines = Array.from({ length: 2000 }, (_, i) => `line ${i} fine`)
    lines[1500] = "it broke"
    const { id, logId } = await running({ log: lines.join("\n") })
    await ask(id, { log: logId })
    const first = await answer(id)
    expect(first.length).toBeLessThan(18_000)
    const next = JSON.parse(/For what follows: (.*)/.exec(first)![1]!)
    await ask(id, next)
    expect(await answer(id)).toContain(`\n${next.line}: line`)
    await ask(id, { log: logId, search: "BROKE" })
    expect(await answer(id)).toContain("\n1501: it broke\n")
  })

  it("gets a long answer in parts that close what they quote", async () => {
    const { id, issue } = await running()
    for (let i = 0; i < 8; i++) {
      await makeReport(test.db, { issueId: issue.id, text: "x".repeat(3900) })
    }
    await ask(id, { read: { issue: issue.number } })
    const first = await answer(id)
    expect(first.length).toBeLessThan(18_000)
    const [, tag] = /<(untrusted-\w+) source="part of an answer">/.exec(first)!
    expect(first).toContain(`</${tag}>\nFor what follows: {"read"`)
    await ask(id, JSON.parse(/For what follows: (.*)/.exec(first)![1]!))
    expect(await answer(id)).toContain("Characters 16001 to")
  })

  it("hears what is wrong with a request, and nothing is done", async () => {
    const { id } = await running()
    await ask(id, { access: { repositories: [] } }, { key: "x" })
    expect(await answer(id)).toContain("Request 2 has none of the forms")
    await say(id, 'KAIDO-CALL\n{"topic": "kai')
    expect(await answer(id)).toContain("not valid JSON")
  })

  it("asks only at the start of its own last message", () => {
    const line = '{"topic": "kaido"}'
    expect(readMessageCall(`KAIDO-CALL\n${line}`)?.requests).toHaveLength(1)
    expect(
      readMessageCall(`KAIDO-CALL\n\`\`\`json\n${line}\n\`\`\``)?.requests,
    ).toHaveLength(1)
    expect(readMessageCall(`The report says:\nKAIDO-CALL\n${line}`)).toBeNull()
    expect(readMessageCall(`> KAIDO-CALL\n${line}`)).toBeNull()
  })

  it("is not taken to be done with what it pushed", async () => {
    const { id } = await running()
    fakes.fixer.set((await read(id)).sessionId!, {
      state: "turn_ended",
      branch: "claude/half-done",
      lastMessage: { text: 'KAIDO-CALL\n{"topic": "access"}' },
    })
    await bench.pass()
    expect(await read(id)).toMatchObject({
      state: "session_running",
      prNumber: null,
    })
    // Without times, the same words are the ones that were answered.
    await bench.pass()
    expect((await session(id)).messages).toHaveLength(1)
  })

  it("gets comments that came in with the answer", async () => {
    const { id, issue } = await running()
    fakes.fixer.oneTurn = true
    await addFixerComment(test.db, {
      issueId: issue.id,
      body: "Keep it blue.",
      by: { userId: admin.id, name: admin.name },
      now: bench.now(),
    })
    await ask(id, { topic: "access" })
    const { messages } = await session(id)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain("Keep it blue.")
    expect(messages[0]).toContain("1. topic:")
  })

  it("stops for a person once it has asked too often", async () => {
    const { id } = await running()
    for (let i = 0; i < MESSAGES_MAX; i++) await ask(id, { topic: "access" })
    expect(await answer(id)).toContain("1. topic:")
    await ask(id, { topic: "access" })
    expect(await answer(id)).toContain("This was not answered")
    await ask(id, { topic: "access" })
    expect(await read(id)).toMatchObject({
      state: "paused",
      abandonReason: "needs_person",
      abandonNote: BY_MESSAGE.tooMany(MESSAGES_MAX),
    })
  })

  it("is given up when it does not react to the answer", async () => {
    const { id } = await running()
    await ask(id, { topic: "access" })
    const { sessionId } = await read(id)
    await bench.pass(11)
    await bench.pass()
    const run = await read(id)
    expect(run.sessionId).not.toBe(sessionId)
    expect(timelineOf(run).map(({ detail }) => detail)).toContain(
      BY_MESSAGE.silent,
    )
  })
})

const FIND = {
  tool: "docs/find",
  arguments: { query: "limit" },
  does: "look up the limit in the team's docs",
  why: "The issue names a limit that the code does not have.",
}

describe("the tools of a PCP, by message", () => {
  it("take a person's yes, and the session hears what came of it", async () => {
    const { id, repo, task } = await running({ tools: true })
    expect(task).toContain('{"tools": {…}}')
    await ask(id, { tools: FIND })
    expect(await answer(id)).toContain('"state":"waiting"')
    expect(pcp.ran).toHaveLength(0)
    // It asks something else meanwhile, and the answer comes before its wait.
    const [card] = await callsAsked(test.db, repo.orgId)
    await approveCall(
      test.db,
      {
        orgId: repo.orgId,
        callId: card!.id,
        always: false,
        by: { userId: admin.id, name: admin.name },
      },
      bench.now(),
    )
    await ask(id, { topic: "access" })
    await say(id, "KAIDO-WAIT: tools\nThe limit.")
    await bench.pass()
    await bench.pass()
    expect(pcp.ran).toHaveLength(1)
    expect(await answer(id)).toContain("docs/find")
  })

  it("run once, also where the answer takes a second try", async () => {
    const { id, app } = await running({ tools: true })
    const { orgId, slug } = app
    await allowTool(test.db, { orgId, slug, tool: "docs/find" })
    const { sessionId } = await read(id)
    const real = fakes.fixer.send
    fakes.fixer.send = async () => ({
      ok: false,
      code: "CONFLICT",
      message: "Session is busy.",
    })
    await ask(id, { tools: FIND })
    await bench.pass()
    fakes.fixer.send = real
    await bench.pass()
    expect(pcp.ran).toHaveLength(1)
    expect((await session(id)).messages).toHaveLength(1)
    expect(await answer(id)).toContain('"state":"done"')
    expect(await asked(id)).toHaveLength(1)
    expect((await read(id)).sessionId).toBe(sessionId)
  })
})

it("works for a session that only finds out that it gets no key", async () => {
  setUrl("https://kaido.example")
  const { id, task, logId } = await running()
  expect(codeIn(task)).toBeDefined()
  expect(task).toContain('just KAIDO-CALL and, below it, {"topic": "messages"}')
  await ask(id, { topic: "messages" }, { topic: "asking" }, { log: logId })
  const text = await answer(id)
  expect(text).toContain("You cannot call Kaido from here.")
  expect(text).toContain("KAIDO-ASK:")
  expect(text).toContain("EPIPE")
  expect(text).not.toContain("/api/v1/")
})
