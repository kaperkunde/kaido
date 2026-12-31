import { resetRateLimits } from "@kaperkunde/security"
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest"

import { resetEnv } from "@/lib/env"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApp, makeIssue, makeRepo, makeReport } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { keyFor } from "@/test/run-key"

import { stopFixRun } from "./control"
import { handleLog, logRules } from "./log-call"
import { queueFixRun } from "./queue"
import { buildTask } from "./task"
import { tick } from "./tick"

/** A fix session that looks into the logs of its reports. */

let test: TestDb
let fakes: ReturnType<typeof useFakes>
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
  resetRateLimits()
  fakes = useFakes()
  setUrl("https://kaido.example")
  await test.db.fixRun.deleteMany()
})
afterEach(() => setUrl(url))

const TEXT = "10:02 sync: EPIPE"

/** A fix at work on an issue whose report has a log. */
async function running() {
  const app = await makeApp(test.db)
  const repo = await makeRepo(test.db, { appId: app.id })
  const issue = await makeIssue(test.db, {
    appId: app.id,
    status: "fix_running",
  })
  const addLog = async (issueId: string) => {
    const report = await makeReport(test.db, { issueId })
    return test.db.reportLog.create({
      data: { reportId: report.id, name: "app.log", text: TEXT, bytes: 17 },
    })
  }
  const log = await addLog(issue.id)
  const queued = await queueFixRun(test.db, {
    issueId: issue.id,
    repoId: repo.id,
  })
  if (!queued.ok) throw new Error(queued.message)
  await tick(test.db, new Date())
  const run = await test.db.fixRun.findUniqueOrThrow({
    where: { id: queued.fixRun.id },
  })
  const task = fakes.fixer.sessions.get(run.sessionId!)!.run.task
  return { app, issue, log, run, task, addLog }
}

const get = (id: string, key?: string) =>
  handleLog(
    test.db,
    new Request(`https://kaido.example/api/v1/logs/${id}`, {
      headers: key ? { authorization: `Bearer ${key}` } : {},
    }),
    id,
  )

it("names a log in the task without its text, and gives it for the key", async () => {
  const { log, task } = await running()
  expect(task).toContain(`${log.id}: app.log, with report 1, 17 B`)
  expect(task).toContain("https://kaido.example/api/v1/logs/<id>")
  expect(task).not.toContain(TEXT)
  const response = await get(log.id, await keyFor(test.db, task))
  expect(response.status).toBe(200)
  expect(await response.text()).toBe(TEXT)
})

it("gives no log without the key, or once the run is over", async () => {
  const { log, run, task } = await running()
  expect((await get(log.id)).status).toBe(401)
  expect((await get(log.id, "kd_ask_nope")).status).toBe(401)
  const key = await keyFor(test.db, task)
  await stopFixRun(test.db, run.id, "Sam", new Date())
  expect((await get(log.id, key)).status).toBe(401)
})

it("gives only the logs that the task names", async () => {
  const { app, issue, task, addLog } = await running()
  const key = await keyFor(test.db, task)
  // One that joined later, and one of another issue.
  const joined = await addLog(issue.id)
  const other = await addLog((await makeIssue(test.db, { appId: app.id })).id)
  expect((await get(joined.id, key)).status).toBe(404)
  expect((await get(other.id, key)).status).toBe(404)
})

it("says so where a session cannot open them", () => {
  const logs = [{ id: "log-id", name: "app.log", bytes: 17, report: 1 }]
  const [rule] = logRules(logs, null)
  expect(rule).toContain("cannot open")
  expect(logRules([], null)).toEqual([])
  const task = buildTask({
    repo: "acme/app",
    appName: "Study",
    issueNumber: 7,
    title: null,
    summary: null,
    reasoning: null,
    reports: ["It fails"],
    baseBranch: "main",
    protectedPaths: [],
    logs,
  })
  expect(task).toContain(rule)
  expect(task).not.toContain("log-id")
})
