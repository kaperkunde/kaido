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
import { resetEnv } from "@/lib/env"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApp, makeIssue, makeRepo } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { pullBench } from "@/test/pulls"
import { codeIn, keyFor } from "@/test/run-key"

import { addFixerComment } from "./comments"
import { fixerProviders } from "./connection"
import { disconnectFixer, updateFixer } from "./providers"
import { queueFixRun } from "./queue"
import { tick } from "./tick"

/** Sessions whose environment does not let them call Kaido. */

let test: TestDb
let fakes: ReturnType<typeof useFakes>
let now: Date
const url = process.env.KAIDO_URL

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  fakes = useFakes()
  now = new Date()
  process.env.KAIDO_URL = "https://kaido.example"
  resetEnv()
  await test.db.fixRun.deleteMany()
  await test.db.pullRun.deleteMany()
  await test.db.fixerConnection.deleteMany()
  await test.db.sessionReach.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})
afterEach(() => {
  process.env.KAIDO_URL = url
  resetEnv()
})

async function pass(minutes = 1) {
  now = new Date(now.getTime() + minutes * 60_000)
  await tick(test.db, now)
}

/** A fix in a repository of its own, and the task its session got. */
async function fix(environment: string | null = null) {
  const app = await makeApp(test.db)
  const repo = await makeRepo(test.db, { appId: app.id })
  await test.db.repo.update({
    where: { id: repo.id },
    data: { fixerEnvironmentId: environment },
  })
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
  const run = await test.db.fixRun.findUniqueOrThrow({
    where: { id: queued.fixRun.id },
  })
  return { ...run, task: fakes.fixer.sessions.get(run.sessionId!)!.run.task }
}

async function end(sessionId: string | null) {
  fakes.fixer.set(sessionId!, {
    state: "turn_ended",
    lastMessage: {
      text: "KAIDO-ABANDON: not_a_bug\nIt works as it is meant to.",
      at: new Date(now.getTime() + 1000).toISOString(),
    },
  })
  await pass()
}

/** One whose call for the key is blocked. */
async function missed(environment?: string) {
  const run = await fix(environment)
  await end(run.sessionId)
  return run
}

const cutOff = async () => (await fixerProviders(test.db, now))[0]!.cutOff

describe("sessions that do not get their key", () => {
  it("get tasks without calls after two in a row, and the settings say so", async () => {
    expect(codeIn((await missed()).task)).toBeDefined()
    expect(await cutOff()).toEqual([])
    expect(codeIn((await missed()).task)).toBeDefined()
    expect(await cutOff()).toMatchObject([
      { environment: null, host: "kaido.example", triesAt: expect.any(Date) },
    ])

    const { task, id, sessionId } = await fix()
    expect(codeIn(task)).toBeUndefined()
    expect(task).not.toContain("kaido.example/api/v1/")
    // What it would have looked up is in the task.
    expect(task).toContain("KAIDO-ASK:")
    expect(await test.db.askKey.count({ where: { fixRunId: id } })).toBe(0)
    await end(sessionId)
    expect(await cutOff()).toHaveLength(1)
  })

  it("count once each, and one that gets it starts the count again", async () => {
    await missed()
    const reached = await fix()
    expect(await keyFor(test.db, reached.task)).toBeDefined()
    await end(reached.sessionId)
    await missed()
    expect(await cutOff()).toEqual([])
    expect(codeIn((await fix()).task)).toBeDefined()
  })

  it("are of one environment, which has its own network", async () => {
    await missed("closed")
    await missed("closed")
    expect(codeIn((await fix("closed")).task)).toBeUndefined()
    expect(codeIn((await fix("open")).task)).toBeDefined()
    expect(await cutOff()).toMatchObject([{ environment: "closed" }])
    // No repository uses it any more.
    await test.db.repo.updateMany({ data: { fixerEnvironmentId: "open" } })
    expect(await cutOff()).toEqual([])
  })

  it("try again after a day, or once an admin says so", async () => {
    await missed()
    await missed()
    await pass(24 * 60)
    const again = await missed()
    expect(codeIn(again.task)).toBeDefined()
    expect(codeIn((await fix()).task)).toBeUndefined()

    const said = await updateFixer(test.db, "install", { tryKey: true }, now)
    expect(said.ok).toBe(true)
    expect(await cutOff()).toMatchObject([{ triesAt: null }])
    const { task } = await fix()
    expect(await keyFor(test.db, task)).toBeDefined()
    expect(await cutOff()).toEqual([])
  })

  it("count for a pull request's session too", async () => {
    const bench = pullBench(
      () => test,
      () => fakes,
    )
    bench.reset()
    const tasks: string[] = []
    for (const number of [1, 2, 3]) {
      const repo = await bench.repo()
      bench.open(repo.fullName, number)
      const pressed = await requestMerge(test.db, {
        orgId: repo.orgId,
        repoId: repo.id,
        number,
        head: `sha:topic-${number}`,
        base: "main",
        fix: true,
        acceptNoChecks: false,
        by: "Sam",
        mcp: false,
        now: bench.now(),
      })
      if (!pressed.ok) throw new Error(pressed.message)
      await bench.pass()
      const { sessionId } = await test.db.pullRun.findFirstOrThrow({
        where: { repoId: repo.id },
      })
      tasks.push(fakes.fixer.sessions.get(sessionId!)!.run.task)
      fakes.fixer.set(sessionId!, {
        state: "turn_ended",
        lastMessage: {
          text: "KAIDO-LEFT: It needs another machine.",
          at: new Date(bench.now().getTime() + 1000).toISOString(),
        },
      })
      await bench.pass()
    }
    expect(tasks.map((task) => codeIn(task) !== undefined)).toEqual([
      true,
      true,
      false,
    ])
    expect(tasks[2]).not.toContain("kaido.example/api/v1/")
  })

  it("leave one that is sent on without another code", async () => {
    const first = await fix()
    await missed()
    fakes.fixer.set(first.sessionId!, {
      state: "turn_ended",
      lastMessage: {
        text: "KAIDO-ABANDON: needs_person\nI need you.",
        at: new Date(now.getTime() + 1000).toISOString(),
      },
    })
    await pass()
    expect(await cutOff()).toHaveLength(1)
    await addFixerComment(test.db, {
      issueId: first.issueId,
      body: "Take the first.",
      by: { userId: null, name: "Sam" },
      now,
    })
    await pass()
    const { messages } = fakes.fixer.sessions.get(first.sessionId!)!
    expect(messages.at(-1)).toContain("Take the first.")
    expect(codeIn(messages.join("\n"))).toBeUndefined()
  })

  it("are forgotten with their provider", async () => {
    await test.db.fixerConnection.create({
      data: { id: "other", url: "https://sessions.example/mcp" },
    })
    await test.db.sessionReach.create({
      data: { fixerId: "other", environment: "", triesAt: now },
    })
    expect((await disconnectFixer(test.db, "other")).ok).toBe(true)
    expect(await test.db.sessionReach.count()).toBe(0)
  })
})
