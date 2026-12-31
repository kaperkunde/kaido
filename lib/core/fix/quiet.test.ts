import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { LIMIT } from "@/lib/strings/fix"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApp, makeIssue, makeRepo, makeReport } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { SESSION_TIMEOUT_MS } from "./machine"
import { queueFixRun } from "./queue"
import { timelineOf } from "./store"
import { tick } from "./tick"

/** A session that has finished while its state still says that it works. */

const MINUTE = 60_000
const NOTE = "KAIDO-NOTE\nChecked: with a test.\nCause: a typo."

let test: TestDb
let fakes: ReturnType<typeof useFakes>
let now: Date

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  fakes = useFakes()
  now = new Date()
  await test.db.fixRun.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})

async function pass(minutes = 1) {
  now = new Date(now.getTime() + minutes * MINUTE)
  await tick(test.db, now)
}

/** A run at work, whose session has pushed a branch. */
async function atWork() {
  const app = await makeApp(test.db)
  const repo = await makeRepo(test.db, { appId: app.id })
  const issue = await makeIssue(test.db, {
    appId: app.id,
    status: "fix_running",
  })
  await makeReport(test.db, { issueId: issue.id })
  const queued = await queueFixRun(test.db, {
    issueId: issue.id,
    repoId: repo.id,
  })
  if (!queued.ok) throw new Error(queued.message)
  await pass()
  const { id } = queued.fixRun
  const read = () => test.db.fixRun.findUniqueOrThrow({ where: { id } })
  const { sessionId } = await read()
  const branch = `claude/task-${id}`
  const at = `${repo.fullName}:${branch}`
  fakes.forge.branches.add(at)
  const files = (...names: string[]) =>
    fakes.forge.diffs.set(at, { files: names, additions: 1, deletions: 1 })
  files("src/sync.ts")
  const say = (
    text: string,
    state: "working" | "turn_ended" = "working",
    time: string | undefined = now.toISOString(),
  ) =>
    fakes.fixer.set(sessionId!, {
      state,
      branch,
      lastMessage: { text, at: time },
    })
  return { id, issue, repo: repo.fullName, branch, at, files, say, read }
}

describe("a finished session that is reported as working", () => {
  it("goes on to a pull request once it has been quiet", async () => {
    const run = await atWork()
    run.say(NOTE)
    await pass(5)
    expect((await run.read()).state).toBe("session_running")
    await pass(5)
    await pass()
    expect(await run.read()).toMatchObject({
      state: "pr_open",
      branch: run.branch,
      mergeNote: expect.stringContaining("a typo") as string,
    })
    expect(
      fakes.forge.pullRequests.filter((pr) => pr.repo === run.repo),
    ).toHaveLength(1)
  })

  it("is left alone while its last words are no end, or have no time", async () => {
    const run = await atWork()
    run.say("Running the tests.")
    await pass(60)
    expect((await run.read()).state).toBe("session_running")
    fakes.fixer.set((await run.read()).sessionId!, {
      state: "working",
      branch: run.branch,
      lastMessage: { text: NOTE },
    })
    await pass(60)
    expect((await run.read()).state).toBe("session_running")
    await pass(SESSION_TIMEOUT_MS / MINUTE)
    expect((await run.read()).state).toBe("failed")
  })

  it("is at work again after a comment, until it answers", async () => {
    const run = await atWork()
    run.say(NOTE)
    const comment = await test.db.activityEntry.create({
      data: { issueId: run.issue.id, type: "fixer_comment", body: "And IPv6?" },
    })
    await test.db.fixerDelivery.create({
      data: {
        commentId: comment.id,
        fixRunId: run.id,
        sentAt: new Date(now.getTime() + MINUTE),
      },
    })
    await pass(30)
    expect((await run.read()).state).toBe("session_running")
    run.say(NOTE)
    await pass(10)
    expect((await run.read()).state).toBe("pr_open")
  })

  it("does not take words from before the usage limit for its last", async () => {
    const run = await atWork()
    run.say(NOTE)
    const row = await run.read()
    await test.db.fixRun.update({
      where: { id: run.id },
      data: {
        timeline: [
          ...timelineOf(row),
          {
            at: new Date(now.getTime() + MINUTE).toISOString(),
            event: LIMIT.stopped,
          },
        ],
      },
    })
    await pass(30)
    expect((await run.read()).state).toBe("session_running")
  })
})

describe("a branch that a person merged before Kaido saw the end", () => {
  it.each(["has no changes left", "is gone"])(
    "ends the run as merged when it %s",
    async (how) => {
      const run = await atWork()
      if (how === "is gone") fakes.forge.branches.delete(run.at)
      else run.files()
      fakes.forge.pullRequests.push({
        repo: run.repo,
        number: 55,
        url: "https://forge.example/pull/55",
        state: "closed",
        merged: true,
        head: run.branch,
        base: "main",
        title: "By hand",
        body: "",
        labels: [],
      })
      run.say(NOTE, "turn_ended")
      await pass()
      const row = await run.read()
      expect(row).toMatchObject({
        state: "merged",
        branch: run.branch,
        prNumber: 55,
        attempts: 1,
      })
      expect(row.finishedAt).not.toBeNull()
      expect(
        await test.db.issue.findUniqueOrThrow({ where: { id: run.issue.id } }),
      ).toMatchObject({ status: "closed", closeReason: "fixed" })
    },
  )

  it("keeps the issue open where its note says that a part is left", async () => {
    const run = await atWork()
    fakes.forge.branches.delete(run.at)
    fakes.forge.pullRequests.push({
      repo: run.repo,
      number: 57,
      url: "https://forge.example/pull/57",
      state: "closed",
      merged: true,
      head: run.branch,
      base: "main",
      title: "By hand",
      body: "",
      labels: [],
    })
    run.say(`${NOTE}\nStill open: the cause.`, "turn_ended")
    await pass()
    expect(await run.read()).toMatchObject({
      state: "merged",
      mergeNote: expect.stringContaining("Still open: the cause.") as string,
    })
    expect(
      await test.db.issue.findUniqueOrThrow({ where: { id: run.issue.id } }),
    ).toMatchObject({ status: "waiting_review", closeReason: null })
  })

  it("does not count one that went into another branch", async () => {
    const run = await atWork()
    run.files()
    fakes.forge.pullRequests.push({
      repo: run.repo,
      number: 56,
      url: "https://forge.example/pull/56",
      state: "closed",
      merged: true,
      head: run.branch,
      base: "elsewhere",
      title: "By hand",
      body: "",
      labels: [],
    })
    run.say(NOTE, "turn_ended")
    await pass()
    // As for any session that brought nothing: once more, from the start.
    expect(await run.read()).toMatchObject({
      state: "session_running",
      attempts: 2,
      prNumber: null,
    })
  })
})
