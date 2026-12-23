import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { timelineOf } from "@/lib/core/fix/store"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeFixRun, makeIssue, makeRepo } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { mcpCall, mcpRequest } from "@/test/mcp"
import { ciCheck, MINUTE, pullBench } from "@/test/pulls"

import { startPullCare } from "./care"
import { cancelMerge, requestMerge, type MergeInput } from "./merge"

let test: TestDb
let fakes: ReturnType<typeof useFakes>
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
  bench.reset()
  await test.db.organization.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})

type Repo = Awaited<ReturnType<typeof bench.repo>>

const press = (repo: Repo, extra: Partial<MergeInput> = {}) =>
  requestMerge(test.db, {
    orgId: repo.orgId,
    repoId: repo.id,
    number: 1,
    head: "sha:topic-1",
    base: "main",
    fix: false,
    acceptNoChecks: false,
    by: "Kim",
    mcp: false,
    now: bench.now(),
    ...extra,
  })

async function setUp(
  pull: Parameters<typeof bench.open>[2] = {},
  data: Parameters<typeof bench.repo>[0] = {},
) {
  const repo = await bench.repo(data)
  const open = bench.open(repo.fullName, 1, pull)
  return { repo, open }
}

const merges = () => bench.calls("mergePullRequest")

/** Presses on a green one and lets the checks settle. */
async function pressed(repo: Repo, extra: Partial<MergeInput> = {}) {
  const result = await press(repo, extra)
  await bench.pass()
  await bench.pass(3)
  return result
}

/** Presses on a red one and lets the session start. */
async function fixing() {
  const at = await setUp()
  await press(at.repo, { fix: true })
  await bench.pass()
  return at
}

/** The session pushes, Kaido adds it, the checks settle. */
async function finishes(
  repo: Repo,
  push: Parameters<typeof bench.push>[1] = {},
) {
  const made = await bench.push(repo.id, push)
  await bench.pass()
  await bench.pass(3)
  return made
}

describe("merging a green one", () => {
  it("merges at once where the required checks all passed", async () => {
    const { repo } = await setUp(
      { checks: [ciCheck("passed")] },
      { requiredChecks: ["test"] },
    )
    expect(await press(repo)).toMatchObject({ ok: true, state: "merged" })
    expect(merges()).toMatchObject([
      { args: [1, "sha:topic-1", { squashFirst: true }] },
    ])
    expect(bench.sessions()).toEqual([])
    const run = await bench.run(repo.id)
    expect(timelineOf(run)).toMatchObject([
      { event: "Merge asked", detail: "by Kim" },
      { event: "Merged", detail: "At the request of Kim" },
    ])
  })

  it("waits for checks that have not registered yet", async () => {
    const { repo } = await setUp({ checks: [ciCheck("passed", "preview")] })
    expect(await press(repo)).toMatchObject({ state: "checking" })
    expect(merges()).toEqual([])
    fakes.forge.checks.set("sha:topic-1", [
      ciCheck("passed", "preview"),
      ciCheck("failed"),
    ])
    await bench.pass()
    await bench.pass(3)
    expect((await bench.run(repo.id)).state).toBe("stopped")
    expect(merges()).toEqual([])
  })

  it("asks first where there are no checks at all", async () => {
    const { repo } = await setUp({ checks: [] })
    expect(await press(repo)).toMatchObject({ ok: false })
    expect(merges()).toEqual([])
    await pressed(repo, { acceptNoChecks: true })
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("merges at once without checks where the last push is a while ago", async () => {
    const { repo, open } = await setUp({ checks: [] })
    open.updatedAt = new Date(bench.now().getTime() - 3 * MINUTE)
    expect(await press(repo)).toMatchObject({ ok: false })
    expect(await press(repo, { acceptNoChecks: true })).toMatchObject({
      ok: true,
      state: "merged",
    })
    expect(merges()).toHaveLength(1)
  })

  it("waits out what is left after a push just now", async () => {
    const { repo, open } = await setUp({ checks: [] })
    open.updatedAt = new Date(bench.now().getTime() - MINUTE - 1)
    expect(await press(repo, { acceptNoChecks: true })).toMatchObject({
      state: "checking",
    })
    await bench.pass()
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("does not take a missing required check for no checks", async () => {
    const { repo, open } = await setUp(
      { checks: [] },
      { requiredChecks: ["test"] },
    )
    open.updatedAt = new Date(bench.now().getTime() - 60 * MINUTE)
    await pressed(repo, { acceptNoChecks: true })
    expect((await bench.run(repo.id)).state).toBe("checking")
    expect(merges()).toEqual([])
  })

  it("keeps that answer while the forge works out conflicts", async () => {
    const { repo, open } = await setUp({ checks: [], mergeable: null })
    await press(repo, { acceptNoChecks: true })
    open.mergeable = true
    await bench.pass(3)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("refuses a draft, a changed head and another base", async () => {
    const draft = await setUp({ draft: true })
    expect(await press(draft.repo, { fix: true })).toMatchObject({
      ok: false,
      message: "A draft cannot be merged.",
    })
    const { repo } = await setUp({ checks: [ciCheck("passed")] })
    expect(await press(repo, { head: "sha:older" })).toMatchObject({
      ok: false,
    })
    expect(await press(repo, { base: "dev" })).toMatchObject({ ok: false })
    expect(await test.db.pullRun.count()).toBe(0)
  })

  it("never goes past branch protection", async () => {
    const { repo } = await setUp({
      checks: [ciCheck("passed")],
      blocked: true,
    })
    await pressed(repo)
    expect((await bench.run(repo.id)).outcome).toContain("required review")
    expect(merges()).toEqual([])
  })

  it("says when the forge refuses the merge", async () => {
    const { repo } = await setUp({ checks: [ciCheck("passed")] })
    fakes.forge.refuseMerge = true
    await pressed(repo)
    expect((await bench.run(repo.id)).outcome).toContain("refused the merge")
    expect(await bench.run(repo.id)).toMatchObject({
      state: "stopped",
      activeKey: null,
    })
  })

  it("merges a fork and a repository with fixing off, but fixes neither", async () => {
    const fork = await setUp({ ownBranch: false, checks: [ciCheck("passed")] })
    await pressed(fork.repo)
    expect((await bench.run(fork.repo.id)).state).toBe("merged")
    const off = await setUp(
      { checks: [ciCheck("passed")] },
      { fixingEnabled: false },
    )
    await pressed(off.repo)
    expect((await bench.run(off.repo.id)).state).toBe("merged")

    const redFork = await setUp({ ownBranch: false })
    const forked = await press(redFork.repo, { fix: true })
    expect(!forked.ok && forked.message).toContain("fork")
    const redOff = await setUp({}, { fixingEnabled: false })
    const refused = await press(redOff.repo, { fix: true })
    expect(!refused.ok && refused.message).toContain("Fixing is off")
    expect(bench.sessions()).toEqual([])
  })
})

describe("checks still running", () => {
  it("waits for them, then merges", async () => {
    const { repo } = await setUp({ checks: [ciCheck("pending")] })
    expect(await press(repo, { fix: true })).toMatchObject({
      state: "checking",
    })
    await bench.pass()
    expect(merges()).toEqual([])
    fakes.forge.checks.set("sha:topic-1", [ciCheck("passed")])
    await bench.pass(3)
    expect((await bench.run(repo.id)).state).toBe("merged")
    expect(bench.sessions()).toEqual([])
  })

  it("goes to the fixer when they fail, and only then", async () => {
    const { repo } = await setUp({ checks: [ciCheck("pending")] })
    await press(repo, { fix: true })
    fakes.forge.checks.set("sha:topic-1", [ciCheck("failed")])
    await bench.pass(3)
    await bench.pass()
    expect(bench.sessions()).toHaveLength(1)
    await finishes(repo)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })
})

describe("fixing first", () => {
  it("merges the head seen plus the fixer's commits, without asking again", async () => {
    const { repo } = await fixing()
    expect(bench.sessions()[0]!.run.task).toContain("asked for this pull")
    const { sha } = await finishes(repo)
    expect(merges()).toMatchObject([{ args: [1, sha, { squashFirst: true }] }])
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("is refused without the person's yes", async () => {
    const { repo } = await setUp()
    expect(await press(repo)).toMatchObject({ ok: false, code: "CONFLICT" })
    expect(await test.db.pullRun.count()).toBe(0)
  })

  it.each([
    ["somebody pushes during the session", "Somebody else pushed"],
    ["the base branch changes", "base branch changed"],
    ["it becomes a draft", "became a draft"],
    ["it is closed", "was closed"],
  ])("drops the merge when %s", async (what, why) => {
    const { repo, open } = await fixing()
    await bench.push(repo.id)
    if (what.startsWith("somebody")) {
      fakes.forge.heads.set(`${repo.fullName}:topic-1`, "sha:theirs")
    }
    if (what.startsWith("the base")) open.base = "dev"
    if (what.endsWith("draft")) open.draft = true
    if (what.endsWith("closed")) open.state = "closed" as never
    await bench.pass()
    await bench.pass(3)
    const run = await bench.run(repo.id)
    expect(run.state).toBe("stopped")
    expect(run.outcome).toContain("Not merged.")
    expect(run.outcome).toContain(why)
    expect(merges()).toEqual([])
  })

  it("drops it when somebody pushes while the checks run", async () => {
    const { repo } = await fixing()
    await bench.push(repo.id, { checks: [ciCheck("pending")] })
    await bench.pass()
    fakes.forge.heads.set(`${repo.fullName}:topic-1`, "sha:theirs")
    await bench.pass(3)
    expect((await bench.run(repo.id)).state).toBe("stopped")
    expect(merges()).toEqual([])
  })

  it.each([
    ["gives up", { said: "KAIDO-LEFT: It should not be fixed." }],
    ["touches a protected path", { files: [".github/workflows/ci.yml"] }],
    ["leaves the checks red", { checks: [ciCheck("failed")] }],
  ])("does not merge when the fixer %s", async (_what, push) => {
    const { repo } = await fixing()
    await finishes(repo, push)
    const run = await bench.run(repo.id)
    expect(run.state).toBe("stopped")
    expect(run.outcome).toContain("Not merged.")
    expect(merges()).toEqual([])
  })

  it("does not merge when the fixer's commit has no checks", async () => {
    const { repo } = await fixing()
    await finishes(repo, { checks: [] })
    await bench.pass(61)
    expect((await bench.run(repo.id)).outcome).toContain("Not merged.")
    expect(merges()).toEqual([])
  })

  it("is one run when pressed twice", async () => {
    const { repo } = await setUp()
    const [first, second] = await Promise.all([
      press(repo, { fix: true }),
      press(repo, { fix: true }),
    ])
    expect(first.ok && second.ok && first.runId === second.runId).toBe(true)
    await bench.pass()
    expect(await press(repo, { fix: true })).toMatchObject({ already: true })
    expect(bench.sessions()).toHaveLength(1)
    expect(await test.db.pullRun.count()).toBe(1)
  })

  it("can be cancelled while the session runs", async () => {
    const { repo } = await fixing()
    const run = await bench.run(repo.id)
    expect(
      await cancelMerge(test.db, {
        orgId: repo.orgId,
        runId: run.id,
        by: "Sam",
        mcp: false,
        now: bench.now(),
      }),
    ).toMatchObject({ ok: true })
    expect(bench.sessions()[0]).toMatchObject({ stopped: true })
    await bench.pass()
    await bench.pass(3)
    const after = await bench.run(repo.id)
    expect(after).toMatchObject({ state: "cancelled", merge: false })
    expect(timelineOf(after).at(-1)).toMatchObject({
      event: "Merge cancelled",
      detail: "by Sam",
    })
    expect(merges()).toEqual([])
  })

  it("starts the count of tries again", async () => {
    const { repo } = await setUp()
    await test.db.pullRun.createMany({
      data: [true, false].map((fresh) => ({
        orgId: repo.orgId,
        repoId: repo.id,
        prNumber: 1,
        title: "Change 1",
        headRef: "topic-1",
        baseRef: "main",
        state: "stopped" as const,
        trigger: "schedule" as const,
        fresh,
        worked: true,
        startSha: "sha:topic-1",
        headSha: "sha:topic-1",
        createdAt: new Date(bench.now().getTime() - MINUTE),
      })),
    })
    await press(repo, { fix: true })
    await bench.pass()
    expect(bench.sessions()).toHaveLength(1)
    expect((await bench.run(repo.id)).fresh).toBe(true)
  })
})

describe("a run of the rule", () => {
  const care = (repo: Repo) =>
    startPullCare(test.db, {
      orgId: repo.orgId,
      trigger: "schedule",
      now: bench.now(),
    })

  it("never merges, however green it gets", async () => {
    const { repo } = await setUp()
    await care(repo)
    await bench.pass()
    await finishes(repo)
    expect((await bench.run(repo.id)).state).toBe("passed")
    expect(merges()).toEqual([])
  })

  it("merges once a person presses while it works, and not after a cancel", async () => {
    for (const cancel of [false, true]) {
      fakes.forge.calls.length = 0
      const repo = await bench.repo()
      bench.open(repo.fullName, 1)
      await care(repo)
      await bench.pass()
      const pressed = await press(repo, { fix: true })
      if (!pressed.ok) throw new Error(pressed.message)
      if (cancel) {
        await cancelMerge(test.db, {
          orgId: repo.orgId,
          runId: pressed.runId,
          by: "Kim",
          mcp: false,
          now: bench.now(),
        })
      }
      await finishes(repo)
      expect((await bench.run(repo.id)).state).toBe(
        cancel ? "passed" : "merged",
      )
      expect(merges()).toHaveLength(cancel ? 0 : 1)
    }
  })
})

describe("a pull request a fix run owns", () => {
  async function owned(state: "pr_open" | "pr_for_human" | "waiting_ci") {
    const { repo } = await setUp({
      head: "claude/fix-1",
      checks: [ciCheck("passed")],
    })
    const link = await test.db.appRepo.findFirstOrThrow({
      where: { repoId: repo.id },
    })
    const issue = await makeIssue(test.db, {
      appId: link.appId,
      status: "fix_running",
    })
    const fix = await makeFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
      state,
      prNumber: 1,
      branch: "claude/fix-1",
    })
    // Where the fix run is at work the press is refused: no passes.
    const by = state === "waiting_ci" ? press : pressed
    const result = await by(repo, { head: "sha:claude/fix-1" })
    const after = await test.db.fixRun.findUniqueOrThrow({
      where: { id: fix.id },
    })
    return { result, fix: after, issueId: issue.id }
  }

  it.each(["pr_open", "pr_for_human"] as const)(
    "settles a run at %s and its issue as any merge does",
    async (state) => {
      const { result, fix, issueId } = await owned(state)
      expect(result).toMatchObject({ ok: true })
      expect(fix.state).toBe("merged")
      const issue = await test.db.issue.findUniqueOrThrow({
        where: { id: issueId },
      })
      expect(issue.status).toBe("closed")
    },
  )

  it("leaves one that is about to merge it itself", async () => {
    const { result, fix } = await owned("waiting_ci")
    expect(result).toMatchObject({ ok: false })
    expect(fix.state).toBe("waiting_ci")
    expect(merges()).toEqual([])
  })
})

describe("over MCP", () => {
  it("calls none of its writes destructive", async () => {
    const admin = await makeAdmin(test.db)
    const listed = await mcpRequest({ db: test.db, admin }, "tools/list")
    const tools = listed.tools as { name: string; annotations: object }[]
    for (const name of [
      "merge_pull_request",
      "run_pull_fixer",
      "update_pull_rule",
    ]) {
      expect(
        tools.find((tool) => tool.name === name)?.annotations,
      ).toMatchObject({ destructiveHint: false })
    }
  })

  it("records the door, and stays in the organization", async () => {
    const { repo } = await setUp({ checks: [ciCheck("passed")] })
    const other = await makeRepo(test.db)
    const admin = await makeAdmin(test.db, { name: "Kim" })
    const caller = { db: test.db, admin }
    const org = await test.db.organization.findUniqueOrThrow({
      where: { id: repo.orgId },
    })
    const elsewhere = await test.db.organization.findUniqueOrThrow({
      where: { id: other.orgId },
    })
    const input = {
      repoId: repo.id,
      number: 1,
      head: "sha:topic-1",
      base: "main",
    }
    const refused = await mcpCall(caller, "merge_pull_request", {
      ...input,
      organization: elsewhere.slug,
    })
    expect(refused.isError).toBe(true)
    const done = await mcpCall(caller, "merge_pull_request", {
      ...input,
      organization: org.slug,
    })
    expect(done.structuredContent).toMatchObject({ state: "checking" })
    expect(timelineOf(await bench.run(repo.id))[0]?.detail).toBe(
      "by Kim, through MCP",
    )
  })
})

describe("every check of the commit before the fix", () => {
  const both = [ciCheck("failed"), ciCheck("passed", "preview")]

  it("must show on the fixer's commit", async () => {
    const { repo } = await setUp({ checks: both })
    await press(repo, { fix: true })
    await bench.pass()
    await finishes(repo, { checks: [ciCheck("passed", "preview")] })
    expect((await bench.run(repo.id)).state).toBe("checking")
    await bench.pass(61)
    const run = await bench.run(repo.id)
    expect(run.outcome).toContain("never ran: test")
    expect(merges()).toEqual([])
  })

  it("still must when a person presses again", async () => {
    const { repo } = await setUp({ checks: both }, { requiredChecks: [] })
    await press(repo, { fix: true })
    await bench.pass()
    const only = [ciCheck("passed", "preview")]
    const { sha } = await finishes(repo, { checks: only })
    await bench.pass(61)
    fakes.forge.heads.set(`${repo.fullName}:topic-1`, sha)
    await test.db.repo.update({
      where: { id: repo.id },
      data: { requiredChecks: ["preview"] },
    })
    const again = await press(repo, { head: sha })
    expect(!again.ok && again.message).toContain("never ran on it: test")
    expect(merges()).toEqual([])
  })
})

describe("a branch that others merge into", () => {
  it.each([
    ["the target branch", "dev", {}],
    ["the default branch", "main", { base: "release" }],
    ["another pull request's base", "release", {}],
  ])("is never fixed: %s", async (_what, head, extra) => {
    const { repo, open } = await setUp(
      { head, ...extra },
      { baseBranch: "trunk", targetBranch: "dev" },
    )
    bench.open(repo.fullName, 2, { base: "release" })
    const result = await press(repo, {
      fix: true,
      head: `sha:${head}`,
      base: open.base,
    })
    expect(!result.ok && result.message).toContain("others merge into")
    expect(await test.db.pullRun.count()).toBe(0)
  })

  it("is not fixed where it became one while the run waited", async () => {
    const { repo } = await setUp()
    await press(repo, { fix: true })
    bench.open(repo.fullName, 2, { base: "topic-1" })
    await bench.pass()
    expect(bench.sessions()).toEqual([])
    expect((await bench.run(repo.id)).outcome).toContain("others merge into")
  })

  it("may still be merged once green", async () => {
    const { repo } = await setUp(
      { head: "dev", checks: [ciCheck("passed")] },
      { targetBranch: "dev" },
    )
    await pressed(repo, { head: "sha:dev" })
    expect(merges()).toHaveLength(1)
  })
})

describe("a press that meets a run of the rule", () => {
  it("ends up pending on it", async () => {
    const { repo } = await setUp()
    // The rule's run appears after the press has looked for one.
    const spy = vi
      .spyOn(test.db.pullRun, "findUnique")
      .mockImplementationOnce((async () => {
        spy.mockRestore()
        await startPullCare(test.db, {
          orgId: repo.orgId,
          trigger: "schedule",
          now: bench.now(),
        })
        return null
      }) as unknown as typeof test.db.pullRun.findUnique)
    expect(await press(repo, { fix: true })).toMatchObject({ ok: true })
    expect(await bench.run(repo.id)).toMatchObject({
      trigger: "schedule",
      merge: true,
    })
    expect(await test.db.pullRun.count()).toBe(1)
  })
})

describe("no checks, accepted", () => {
  it("does not carry over to the fixer's commit", async () => {
    const { repo, open } = await setUp({ checks: [], mergeable: null })
    await press(repo, { fix: true, acceptNoChecks: true })
    open.mergeable = false
    await bench.pass(3)
    await bench.pass()
    await bench.push(repo.id, { checks: [] })
    await bench.pass()
    open.mergeable = true
    await bench.pass(3)
    const run = await bench.run(repo.id)
    expect(run.outcome).toContain("No checks ran")
    expect(merges()).toEqual([])
  })
})

describe("a check that never runs", () => {
  /** The fixer's commit has lost "test", renamed or filtered away. */
  async function gaveUp() {
    const { repo } = await setUp({
      checks: [ciCheck("failed"), ciCheck("passed", "preview")],
    })
    await press(repo, { fix: true })
    await bench.pass()
    const only = [ciCheck("passed", "preview")]
    const { sha } = await finishes(repo, { checks: only })
    await bench.pass(61)
    fakes.forge.heads.set(`${repo.fullName}:topic-1`, sha)
    return { repo, sha }
  }

  it("is named at the next press, which may merge without it", async () => {
    const { repo, sha } = await gaveUp()
    const refused = await press(repo, { head: sha })
    expect(!refused.ok && refused.message).toContain("never ran on it: test")
    const admin = await makeAdmin(test.db)
    await test.db.pullRequestSnapshot.create({
      data: {
        repoId: repo.id,
        items: [
          {
            number: 1,
            title: "Change 1",
            author: "sam",
            isBot: false,
            draft: false,
            base: "main",
            head: "topic-1",
            ownBranch: true,
            headSha: sha,
            headByPerson: false,
            labels: [],
            checks: "passed",
            conflicts: false,
            createdAt: "2026-12-01T00:00:00.000Z",
          },
        ],
        readAt: bench.now(),
        triedAt: bench.now(),
      },
    })
    const listed = await mcpCall({ db: test.db, admin }, "list_pull_requests")
    expect(listed.structuredContent).toMatchObject({
      pullRequests: [{ fixer: { missing: ["test"] } }],
    })
    await pressed(repo, { head: sha, acceptMissing: ["test"] })
    expect((await bench.run(repo.id)).state).toBe("merged")
  })
})

describe("conflicts alone", () => {
  const preview = [ciCheck("passed", "preview")]

  it("asks for a second press where no checks are required", async () => {
    const { repo } = await setUp({ checks: preview, mergeable: false })
    const open = fakes.forge.openPulls.get(`${repo.fullName}#1`)!
    await press(repo, { fix: true })
    await bench.pass()
    await bench.push(repo.id, { checks: preview })
    await bench.pass()
    open.mergeable = true
    await bench.pass(3)
    const run = await bench.run(repo.id)
    expect(run.outcome).toContain("press Merge again")
    expect(merges()).toEqual([])
    await pressed(repo, { head: run.headSha })
    expect(merges()).toHaveLength(1)
  })

  it("merges where the required checks are named", async () => {
    const { repo, open } = await setUp(
      { checks: preview, mergeable: false },
      { requiredChecks: ["test"] },
    )
    await press(repo, { fix: true })
    await bench.pass()
    await bench.push(repo.id, {
      checks: [...preview, ciCheck("passed")],
    })
    await bench.pass()
    open.mergeable = true
    await bench.pass(3)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })
})
