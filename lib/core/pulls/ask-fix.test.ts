import type { FakeLlm, FakeRequest } from "@kaperkunde/ai/testing"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { registry } from "@/lib/core/actions/registry"
import { messagesOf } from "@/lib/core/chat/messages"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeFixRun, makeIssue } from "@/test/factories"
import {
  createFakeLlm,
  resetOverrides,
  useFakes,
  useLlmEnv,
} from "@/test/fakes"
import { ciCheck, pullBench } from "@/test/pulls"

import { tick as readPulls } from "./read"
import { requestMerge } from "./merge"

/** What a person writes about a pull request that is no issue's. */

describe("the chat of a pull request", () => {
  let test: TestDb
  let fakes: ReturnType<typeof useFakes>
  let llm: FakeLlm
  let restore: () => void
  /** What the model makes of the text. */
  let intent: string
  let requests: FakeRequest[]
  let admin: ActionCtx["admin"]
  const bench = pullBench(
    () => test,
    () => fakes,
  )

  beforeAll(async () => {
    test = await createTestDb()
    admin = await makeAdmin(test.db, { name: "Sam" })
    llm = await createFakeLlm()
    restore = useLlmEnv(llm.baseURL)
  })
  afterAll(async () => {
    restore()
    resetOverrides()
    await llm.close()
    await test.close()
  })
  beforeEach(async () => {
    resetOverrides()
    fakes = useFakes()
    fakes.forge.history = { own: ["test"], merged: [] }
    bench.reset()
    requests = []
    intent = "answer"
    llm.setScript((request) => {
      requests.push(request)
      const args = { intent, button: null, number: null, question: null }
      return request.tools.includes("understand")
        ? { calls: [{ name: "understand", args }] }
        : { text: "Its checks passed." }
    })
    await test.db.organization.deleteMany()
    await test.pg.exec("DELETE FROM queue.jobs")
  })

  async function setUp(pull: Parameters<typeof bench.open>[2] = {}) {
    const repo = await bench.repo()
    const open = bench.open(repo.fullName, 1, {
      checks: [ciCheck("passed")],
      ...pull,
    })
    await readPulls(test.db, bench.now())
    return { repo, open }
  }
  type At = Awaited<ReturnType<typeof setUp>>

  const act = (at: At, name: string, input: object) =>
    executeAction(
      registry.find((one) => one.name === name)!,
      { db: test.db, admin, orgId: at.repo.orgId, now: bench.now() },
      { pull: { repoId: at.repo.id, number: 1 }, ...input },
    )
  const say = (at: At, text: string) => act(at, "chat", { text })
  const pressFix = (at: At) =>
    act(at, "fix_pull_request", {
      pull: undefined,
      repoId: at.repo.id,
      number: 1,
    })
  const stored = (at: At) =>
    messagesOf(test.db, {
      orgId: at.repo.orgId,
      pull: { repoId: at.repo.id, number: 1 },
    })
  const press = async (at: At) => {
    const asked = await requestMerge(test.db, {
      orgId: at.repo.orgId,
      repoId: at.repo.id,
      number: 1,
      head: `sha:${at.open.head}`,
      base: "main",
      fix: true,
      acceptNoChecks: false,
      by: "Sam",
      mcp: false,
      now: bench.now(),
    })
    expect(asked).toMatchObject({ ok: true })
  }
  /** A merge was asked for, and only a person can get it on. */
  async function stuck() {
    const at = await setUp({ checks: [ciCheck("failed")] })
    await press(at)
    await bench.pass()
    const { id, sessionId } = await bench.run(at.repo.id)
    await test.db.pullRun.update({
      where: { id },
      data: {
        state: "checking",
        blockedOn: "Which colour?",
        stuck: { code: "code" },
        checkingAt: bench.now(),
      },
    })
    await readPulls(test.db, bench.now())
    return { ...at, first: sessionId! }
  }

  it("reaches a new session where the run waits for a person", async () => {
    const at = await stuck()
    expect(await say(at, "Make it blue.")).toMatchObject({ ok: true })
    await bench.pass()
    const run = await bench.run(at.repo.id)
    expect(run).toMatchObject({ state: "running", merge: true })
    expect(run.sessionId).not.toBe(at.first)
    expect(fakes.fixer.sessions.get(run.sessionId!)!.run.task).toContain(
      "Make it blue.",
    )
    expect((await stored(at))[0]).toMatchObject({
      state: "waiting",
      sentAt: expect.any(Date),
    })
  })

  it("comes before a merge that waits for its checks", async () => {
    const at = await setUp({ checks: [ciCheck("pending")] })
    await press(at)
    expect(await bench.run(at.repo.id)).toMatchObject({ state: "checking" })
    await readPulls(test.db, bench.now())
    await say(at, "Leave the old name in.")
    // Green meanwhile, so nothing else is left for a session.
    fakes.forge.checks.set(`sha:${at.open.head}`, [ciCheck("passed")])
    await bench.pass(30)
    expect(bench.calls("mergePullRequest")).toEqual([])
    const run = await bench.run(at.repo.id)
    expect(run.state).toBe("running")
    expect(bench.sessions()[0]!.run.task).toContain("Leave the old name in.")
  })

  it("waits quietly with a merge while a fix run has the branch", async () => {
    const at = await setUp({ checks: [ciCheck("pending")] })
    await press(at)
    await readPulls(test.db, bench.now())
    await say(at, "Leave the old name in.")
    const link = await test.db.appRepo.findFirstOrThrow({
      where: { repoId: at.repo.id },
    })
    const issue = await makeIssue(test.db, {
      appId: link.appId,
      status: "fix_running",
    })
    const fix = await makeFixRun(test.db, {
      issueId: issue.id,
      repoId: at.repo.id,
      state: "paused",
      abandonReason: "needs_person",
      strategy: "pr",
      prNumber: 1,
      branch: at.open.head,
    })
    await bench.pass()
    const lines = async () =>
      ((await bench.run(at.repo.id)).timeline as unknown[]).length
    const before = await lines()
    for (let i = 0; i < 5; i++) {
      await bench.pass()
      expect(await bench.run(at.repo.id)).toMatchObject({
        state: "checking",
        heldById: fix.id,
      })
    }
    expect(await lines()).toBe(before)
    expect(bench.sessions()).toEqual([])

    // The fix run lets go: now the fixer reads it, before the merge.
    await test.db.fixRun.update({
      where: { id: fix.id },
      data: { state: "pr_open" },
    })
    fakes.forge.checks.set(`sha:${at.open.head}`, [ciCheck("passed")])
    for (let i = 0; i < 3; i++) await bench.pass()
    expect(bench.calls("mergePullRequest")).toEqual([])
    expect((await bench.run(at.repo.id)).state).toBe("running")
    expect(bench.sessions()[0]!.run.task).toContain("Leave the old name in.")
  })

  it("is given again to a session that did not take it", async () => {
    const at = await setUp()
    await say(at, "Make it blue.")
    await bench.pass()
    const run = await bench.run(at.repo.id)
    expect(run.state).toBe("running")
    await readPulls(test.db, bench.now())
    fakes.fixer.refuseSend = true
    const said = await say(at, "And round.")
    expect(JSON.stringify(said)).toContain("when its turn comes")
    fakes.fixer.refuseSend = false
    // It had ended its turn by then: that end is the one before these words.
    fakes.fixer.set(run.sessionId!, {
      state: "turn_ended",
      lastMessage: {
        text: "KAIDO-LEFT: Nothing to do.",
        at: bench.now().toISOString(),
      },
    })
    await bench.pass()
    await bench.pass()
    expect(bench.sessions()[0]!.messages.join()).toContain("And round.")
    expect((await bench.run(at.repo.id)).state).toBe("running")
  })

  it("does not keep a run whose session takes nothing any more", async () => {
    const at = await setUp()
    await say(at, "Make it blue.")
    await bench.pass()
    const { sessionId } = await bench.run(at.repo.id)
    await readPulls(test.db, bench.now())
    fakes.fixer.refuseSend = true
    await say(at, "And round.")
    fakes.fixer.set(sessionId!, {
      state: "turn_ended",
      lastMessage: { text: "KAIDO-LEFT: Nothing to do." },
    })
    await bench.pass()
    expect((await bench.run(at.repo.id)).state).toBe("stopped")
    expect((await stored(at)).at(-1)).toMatchObject({
      from: "kaido",
      body: expect.stringContaining("before it could read this"),
    })
  })

  it("says so where the run ends before it reads it", async () => {
    const at = await setUp()
    await say(at, "Make it blue.")
    fakes.forge.openPulls.get(`${at.repo.fullName}#1`)!.state = "closed"
    await bench.pass()
    const all = await stored(at)
    expect(all[0]).toMatchObject({ from: "person", state: "failed" })
    expect(all.at(-1)).toMatchObject({
      from: "kaido",
      body: expect.stringContaining("before it could read this"),
    })
  })

  it("goes back with a press of Fix, also where the rule is off", async () => {
    const at = await setUp()
    await test.db.organization.update({
      where: { id: at.repo.orgId },
      data: { pullCare: false },
    })
    const fix = () => pressFix(at)
    expect(await fix()).toMatchObject({ ok: true })
    await bench.pass()
    const run = await bench.run(at.repo.id)
    expect(run).toMatchObject({ state: "running", merge: false })
    expect(fakes.fixer.sessions.get(run.sessionId!)!.run.task).toContain(
      "sent this pull request back to the fixer",
    )
    // Once more, while it is at work: nothing new, and nothing in the chat.
    expect(await fix()).toMatchObject({ ok: true })
    expect(await test.db.pullRun.count()).toBe(1)
    expect(await stored(at)).toEqual([])
  })

  it("does not go back with a press while a merge is wanted", async () => {
    const at = await setUp({ checks: [ciCheck("pending")] })
    await press(at)
    expect(await pressFix(at)).toMatchObject({
      ok: false,
      code: "CONFLICT",
    })
    expect(await bench.run(at.repo.id)).toMatchObject({ merge: true })
  })

  it("gets words from triage for a comment, and presses nothing", async () => {
    intent = "wait"
    const at = await setUp()
    expect(
      await act(at, "add_comment", { text: "Hold this one.", send: true }),
    ).toMatchObject({ ok: true, posted: "sent", notSent: null })
    expect(requests.flatMap(({ tools }) => tools)).toEqual([])
    expect(await test.db.pullHold.count()).toBe(0)
    expect(await test.db.pullRun.count()).toBe(0)
    expect(
      (await stored(at)).map(({ from, body, comment, state }) => ({
        from,
        body,
        comment,
        state,
      })),
    ).toEqual([
      { from: "person", body: "Hold this one.", comment: true, state: "done" },
      {
        from: "triage",
        body: "Its checks passed.",
        comment: false,
        state: "done",
      },
    ])
  })
})
