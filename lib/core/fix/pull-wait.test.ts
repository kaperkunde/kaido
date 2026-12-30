import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { getFixRun, startWaiting } from "@/lib/core/actions/fix"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import { waitingForYou } from "@/lib/core/issues/waiting"
import { listOpenPulls } from "@/lib/core/pulls/list"
import { tick as readPulls } from "@/lib/core/pulls/read"
import type { Repo } from "@/lib/generated/prisma/client"
import { WAIT, WAIT_PULL } from "@/lib/strings/fix"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeIssue, makeReport } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { ciCheck, pullBench } from "@/test/pulls"

import { queueFixRun } from "./queue"
import { readWait } from "./wait"

/** A fix that waits for a pull request somebody opened before it. */

const DAY = 24 * 60
const WAITS = "KAIDO-WAIT: pull request 207\nIt makes this change already."

it("reads only the exact line", () => {
  expect(readWait(WAITS)).toEqual({
    pull: 207,
    until: "settled",
    note: "It makes this change already.",
  })
  expect(readWait("KAIDO-WAIT: pull request #207")).toMatchObject({ pull: 207 })
  for (const text of [
    `Hello\n${WAITS}`,
    "KAIDO-WAIT: pull request",
    "KAIDO-WAIT: pull request 207 please",
    "KAIDO-WAIT: pull request other/repo#207",
  ]) {
    expect(readWait(text)).toBeNull()
  }
})

describe("a run that waits for a pull request", () => {
  let test: TestDb
  let fakes: ReturnType<typeof useFakes>
  let admin: ActionCtx["admin"]
  const bench = pullBench(
    () => test,
    () => fakes,
  )
  const { pass } = bench

  beforeAll(async () => {
    test = await createTestDb()
    admin = await makeAdmin(test.db)
  })
  afterAll(() => test.close())
  beforeEach(async () => {
    resetOverrides()
    fakes = useFakes()
    bench.reset()
    await test.db.organization.deleteMany()
    await test.db.fixerConnection.deleteMany()
    await test.pg.exec("DELETE FROM queue.jobs")
  })

  const read = (id: string) =>
    test.db.fixRun.findUniqueOrThrow({ where: { id } })
  const session = async (id: string) =>
    fakes.fixer.sessions.get((await read(id)).sessionId!)!
  const heard = async (id: string) => (await session(id)).messages.at(-1)
  const ctx = (): ActionCtx => ({
    db: test.db,
    admin,
    orgId: "",
    now: bench.now(),
  })

  async function fix(repo: Repo, appId: string) {
    const issue = await makeIssue(test.db, { appId, status: "fix_running" })
    await makeReport(test.db, { issueId: issue.id })
    const queued = await queueFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
    })
    if (!queued.ok) throw new Error(queued.message)
    await pass()
    return { id: queued.fixRun.id, issueId: issue.id }
  }

  async function say(id: string, text: string) {
    fakes.fixer.set((await read(id)).sessionId!, {
      state: "turn_ended",
      lastMessage: {
        text,
        at: new Date(+bench.now() + 1000).toISOString(),
      },
    })
    await pass()
  }

  /** One place, and #207 with checks that wait for a machine. */
  async function setUp(checks = [{ ...ciCheck("pending"), queued: true }]) {
    const repo = await bench.repo({ parallelFixes: 1 })
    const { appId } = await test.db.appRepo.findFirstOrThrow({
      where: { repoId: repo.id },
    })
    const pull = bench.open(repo.fullName, 207, { checks })
    const run = await fix(repo, appId)
    const asked = async () => (await waitingForYou(test.db, repo.orgId)).length
    /** Its card, as it is read anew. */
    const listed = async () => {
      await test.db.pullRequestSnapshot.deleteMany()
      await readPulls(test.db, bench.now())
      const filter = { number: 207 }
      const list = await listOpenPulls(test.db, repo.orgId, filter, bench.now())
      return list.items[0]
    }
    return { repo, appId, pull, run, asked, listed }
  }

  it("asks nobody, holds no place, and checks its issue after the merge", async () => {
    const { repo, appId, pull, run, asked, listed } = await setUp()
    expect((await session(run.id)).run.task).toContain(
      "KAIDO-WAIT: pull request <",
    )
    await say(run.id, WAITS)
    expect(await read(run.id)).toMatchObject({
      state: "queued",
      waitingForPull: 207,
      waitedForPulls: [207],
    })
    expect(
      await executeAction(
        getFixRun,
        { ...ctx(), orgId: repo.orgId },
        { runId: run.id },
      ),
    ).toMatchObject({
      ok: true,
      run: {
        waitingForPull: { number: 207 },
        waitNote: "It makes this change already.",
      },
    })
    const other = await fix(repo, appId)
    expect((await read(other.id)).state).toBe("session_running")
    await test.db.fixRun.delete({ where: { id: other.id } })
    await test.db.issue.delete({ where: { id: other.issueId } })

    await pass(10)
    expect((await read(run.id)).state).toBe("queued")
    expect(await listed()).toMatchObject({ needsYou: false })

    // Green: its own card asks for the merge, the issue still does not.
    fakes.forge.checks.set(`sha:${pull.head}`, [ciCheck("passed")])
    await pass(10)
    await pass(10)
    expect((await read(run.id)).waitingForPull).toBe(207)
    expect(await listed()).toMatchObject({ needsYou: true })
    expect(await asked()).toBe(0)
    expect(bench.calls("mergePullRequest")).toEqual([])

    const mergeCommit = "c0ffee1"
    Object.assign(pull, { state: "closed", merged: true, mergeCommit })
    await pass(5)
    await pass()
    expect(await read(run.id)).toMatchObject({
      state: "session_running",
      waitingForPull: null,
      waitingSince: null,
    })
    expect(await heard(run.id)).toContain(
      WAIT_PULL.merged(207, "main", "main", mergeCommit),
    )
    expect(await heard(run.id)).toContain("as commit `c0ffee1`")
    await say(run.id, "KAIDO-ABANDON: already_fixed\nPull request 207 did it.")
    expect(
      await test.db.issue.findUniqueOrThrow({ where: { id: run.issueId } }),
    ).toMatchObject({ status: "closed", closeReason: "fixed" })
  })

  it("goes on in the next pass where it was merged before", async () => {
    const { pull, run } = await setUp()
    Object.assign(pull, { state: "closed", merged: true, base: "release" })
    await say(run.id, WAITS)
    await pass()
    await pass()
    expect((await read(run.id)).state).toBe("session_running")
    expect(await heard(run.id)).toContain(WAIT_PULL.merged(207, null, "main"))
    // Once for each.
    await say(run.id, WAITS)
    await pass()
    expect((await read(run.id)).waitingForPull).toBeNull()
    expect(await heard(run.id)).toContain(WAIT.alone)
  })

  it.each([
    ["closed", 5, WAIT_PULL.closed(207)],
    ["open for too long", 4 * DAY, WAIT_PULL.open(207)],
    ["not there", 5, WAIT.alone],
  ])("tells its session where it is %s", async (how, minutes, words) => {
    const { repo, pull, run } = await setUp()
    await say(run.id, WAITS)
    if (how === "closed") pull.state = "closed"
    if (how === "not there") {
      fakes.forge.openPulls.delete(`${repo.fullName}#207`)
    }
    await pass(minutes)
    await pass()
    expect((await read(run.id)).state).toBe("session_running")
    expect(await heard(run.id)).toContain(words)
  })

  it("keeps waiting while the forge does not answer", async () => {
    const { run } = await setUp()
    await say(run.id, WAITS)
    const { getPullRequest } = fakes.forge
    fakes.forge.getPullRequest = async () => ({
      ok: false,
      code: "UNAVAILABLE",
      message: "No answer.",
    })
    await pass(10)
    expect((await read(run.id)).waitingForPull).toBe(207)
    fakes.forge.getPullRequest = getPullRequest
  })

  it("goes on when a person says so, and ends with its issue", async () => {
    const { repo, appId, run } = await setUp()
    await say(run.id, WAITS)
    expect(
      await executeAction(
        startWaiting,
        { ...ctx(), orgId: repo.orgId },
        { runId: run.id },
      ),
    ).toMatchObject({ ok: true })
    await pass()
    expect((await read(run.id)).state).toBe("session_running")
    expect(await heard(run.id)).toContain(WAIT.alone)
    await test.db.fixRun.delete({ where: { id: run.id } })

    const next = await fix(repo, appId)
    await say(next.id, WAITS)
    await test.db.issue.update({
      where: { id: next.issueId },
      data: { status: "closed", closeReason: "wont_fix" },
    })
    await pass()
    const ended = await read(next.id)
    expect(ended).toMatchObject({
      state: "cancelled",
      waitingForPull: null,
      outcome: WAIT.issueClosed,
    })
  })
})
