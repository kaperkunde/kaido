import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { startPullCare } from "@/lib/core/pulls/care"
import { stopPullRun } from "@/lib/core/pulls/stop"
import { COMMENTS, LEFT, RESUME } from "@/lib/strings/fix"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApp, makeIssue, makeRepo, makeReport } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { pullBench } from "@/test/pulls"

import { addFixerComment } from "./comments"
import { retryFixRun, stopFixRun } from "./control"
import { endRuns } from "./end"
import { pauseRuns } from "./pause-held"
import { queueFixRun } from "./queue"
import { timelineOf } from "./store"
import { tick } from "./tick"

/** A provider like Codex cloud: no message and no stop while a turn runs. */

let test: TestDb
let fakes: ReturnType<typeof useFakes>
let now: Date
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
  fakes.fixer.oneTurn = true
  bench.reset()
  now = new Date()
  await test.db.organization.deleteMany()
  await test.db.leftSession.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})

async function pass(minutes = 1) {
  now = new Date(now.getTime() + minutes * 60_000)
  await tick(test.db, now)
}

/** An issue whose run has its session at work. */
async function working() {
  const app = await makeApp(test.db)
  const repo = await makeRepo(test.db, { appId: app.id })
  const issue = await makeIssue(test.db, {
    appId: app.id,
    status: "fix_running",
  })
  await makeReport(test.db, { issueId: issue.id, text: "Export fails" })
  const id = await queue({ issue, repo })
  await pass()
  return { app, repo, issue, id }
}

async function queue(at: { issue: { id: string }; repo: { id: string } }) {
  const queued = await queueFixRun(test.db, {
    issueId: at.issue.id,
    repoId: at.repo.id,
  })
  if (!queued.ok) throw new Error(queued.message)
  return queued.fixRun.id
}

const read = (id: string) => test.db.fixRun.findUniqueOrThrow({ where: { id } })
const events = async (id: string) =>
  timelineOf(await read(id)).map(({ event }) => event)
const session = (number: number) =>
  fakes.fixer.sessions.get(`session_${number}`)!
const comment = (issueId: string, body: string) =>
  addFixerComment(test.db, {
    issueId,
    body,
    by: { userId: null, name: "Ana" },
    now: (now = new Date(now.getTime() + 1000)),
  })

/** The turn ends with these words, and the branch where there is one. */
function ends(number: number, text: string, branch?: string) {
  now = new Date(now.getTime() + 1000)
  fakes.fixer.set(`session_${number}`, {
    state: "turn_ended",
    ...(branch ? { branch } : {}),
    lastMessage: { text, at: now.toISOString() },
  })
}

function pushes(repo: { fullName: string }, branch: string) {
  fakes.forge.branches.add(`${repo.fullName}:${branch}`)
}

describe("a comment while a turn runs", () => {
  it("goes in once the turn ended, before the work is judged", async () => {
    const { issue, repo, id } = await working()
    const { number } = await read(id)
    expect(await comment(issue.id, "Use the old API")).toMatchObject({
      sentTo: [],
      failed: [],
      later: [number],
    })
    await comment(issue.id, "And keep its name")
    await pass()
    expect(session(1).messages).toEqual([])

    pushes(repo, "codex/one")
    ends(1, "KAIDO-NOTE\nWhat: done.", "codex/one")
    await pass()
    const [message, ...more] = session(1).messages
    expect(more).toEqual([])
    expect(message).toContain(COMMENTS.missed)
    expect(message!.indexOf("Use the old API")).toBeLessThan(
      message!.indexOf("And keep its name"),
    )
    expect(await read(id)).toMatchObject({
      state: "session_running",
      prNumber: null,
    })
    expect(await events(id)).toContain(COMMENTS.sentAfterTurn)

    // Nothing is judged before it answered, and then as always.
    await pass()
    expect((await read(id)).state).toBe("session_running")
    ends(1, "KAIDO-NOTE\nWhat: with the old API.", "codex/one")
    await pass()
    await pass()
    expect(session(1).messages).toHaveLength(1)
    expect(await read(id)).toMatchObject({ branch: "codex/one" })
    expect((await read(id)).state).not.toBe("session_running")
  })

  it("does not hold up work whose session refuses it for good", async () => {
    const { issue, repo, id } = await working()
    await comment(issue.id, "Use the old API")
    pushes(repo, "codex/one")
    ends(1, "KAIDO-NOTE\nWhat: done.", "codex/one")
    fakes.fixer.send = async () =>
      ({ ok: false, code: "INVALID", message: "No." }) as never
    await pass()
    expect((await read(id)).branch).toBe("codex/one")
    expect(
      await test.db.fixerDelivery.findMany({ where: { fixRunId: id } }),
    ).toMatchObject([{ failed: true, sentAt: null }])
  })

  it("is sent once where nobody knows whether it arrived", async () => {
    const { issue, id } = await working()
    await comment(issue.id, "Use the old API")
    ends(1, "Done.")
    fakes.fixer.refuseSend = true
    await pass()
    expect((await read(id)).state).toBe("session_running")
    fakes.fixer.refuseSend = false
    await pass()
    expect(session(1).messages).toEqual([])
  })
})

describe("a stop that does not end the turn", () => {
  it("is said on the run, and trying again waits for the same session", async () => {
    const { id } = await working()
    await stopFixRun(test.db, id, "Ana", now)
    expect(await read(id)).toMatchObject({ state: "cancelled" })
    expect(await events(id)).toContain(LEFT.mayWork)
    expect(await test.db.leftSession.count()).toBe(1)

    expect((await retryFixRun(test.db, id, "Ana")).ok).toBe(true)
    await pass()
    await pass()
    expect(await read(id)).toMatchObject({
      state: "queued",
      blockedOn: LEFT.busy,
      sessionId: "session_1",
    })
    expect(fakes.fixer.sessions.size).toBe(1)
    ends(1, "Done.")
    await pass()
    expect(session(1).messages).toHaveLength(1)
    expect(await read(id)).toMatchObject({
      state: "session_running",
      blockedOn: null,
    })
    expect(await events(id)).toContain(RESUME.resumed)
  })

  it("holds back a new session on the issue, and only there", async () => {
    const at = await working()
    await endRuns(test.db, at.issue.id, now)
    expect(await events(at.id)).toContain(LEFT.mayWork)
    const next = await queue(at)
    expect(next).not.toBe(at.id)
    const other = await makeIssue(test.db, {
      appId: at.app.id,
      status: "fix_running",
    })
    await makeReport(test.db, { issueId: other.id, text: "Import fails" })
    const beside = await queue({ issue: other, repo: at.repo })
    await pass()
    expect(await read(next)).toMatchObject({
      state: "queued",
      blockedOn: LEFT.waits,
    })
    expect((await read(beside)).state).toBe("session_running")

    ends(1, "Done.")
    await pass()
    expect(await read(next)).toMatchObject({
      state: "session_running",
      blockedOn: null,
      sessionId: "session_3",
    })
    expect(await test.db.leftSession.count()).toBe(0)
  })

  it("is waited for no longer than a turn can take", async () => {
    const at = await working()
    await endRuns(test.db, at.issue.id, now)
    const next = await queue(at)
    await pass(6 * 60 + 1)
    expect((await read(next)).state).toBe("session_running")
  })

  it("is said of a run that had its time", async () => {
    const { id } = await working()
    await pass(6 * 60 + 5)
    expect(await read(id)).toMatchObject({
      state: "failed",
      error: LEFT.tooLong,
    })
    expect(await test.db.leftSession.count()).toBe(1)
  })

  it("leaves the session with a run on hold", async () => {
    const { id, issue } = await working()
    await pauseRuns(test.db, issue.id, "Ana", now)
    expect(await events(id)).toContain(LEFT.mayWork)
    await pass()
    await pass()
    expect(fakes.fixer.sessions.size).toBe(1)
    expect(await read(id)).toMatchObject({
      sessionId: "session_1",
      blockedOn: LEFT.busy,
    })
  })

  it("says nothing where the turn ended all the same", async () => {
    const { id } = await working()
    ends(1, "Done.")
    await stopFixRun(test.db, id, "Ana", now)
    expect(await events(id)).not.toContain(LEFT.mayWork)
    expect(await test.db.leftSession.count()).toBe(0)
  })

  it("holds back the next session on a pull request", async () => {
    const repo = await bench.repo()
    bench.open(repo.fullName, 1)
    const care = () =>
      startPullCare(test.db, {
        orgId: repo.orgId,
        trigger: "button",
        now: bench.now(),
      })
    await care()
    await bench.pass()
    const first = await test.db.pullRun.findFirstOrThrow()
    expect(first.state).toBe("running")
    await stopPullRun(test.db, first.id, repo.orgId, "Ana", bench.now())
    const stopped = await test.db.pullRun.findFirstOrThrow()
    expect(timelineOf(stopped).map(({ event }) => event)).toContain(
      LEFT.mayWork,
    )
    await test.db.pullRun.create({
      data: {
        orgId: repo.orgId,
        repoId: repo.id,
        prNumber: 1,
        activeKey: `${repo.id}#1`,
        title: first.title,
        headRef: first.headRef,
        baseRef: first.baseRef,
        headSha: first.headSha,
        startSha: first.startSha,
        trigger: "button",
      },
    })
    const next = () =>
      test.db.pullRun.findFirstOrThrow({ where: { id: { not: first.id } } })
    await bench.pass()
    expect(await next()).toMatchObject({
      state: "queued",
      blockedOn: LEFT.waits,
    })
    ends(1, "Done.")
    await bench.pass()
    expect((await next()).state).toBe("running")
  })
})
