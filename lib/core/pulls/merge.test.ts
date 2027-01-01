import { fail } from "@kaperkunde/next-kit"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import type { ForgeCheckRun, ForgeCommit } from "@/lib/core/contracts/forge"
import { timelineOf } from "@/lib/core/fix/store"
import { overrides } from "@/lib/core/overrides"
import { setPause } from "@/lib/core/fix/usage"
import { tick as readPulls } from "@/lib/core/pulls/read"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeGithubApp,
  makeAdmin,
  makeFixRun,
  makeIssue,
  makeRepo,
} from "@/test/factories"
import { fakeFixer, resetOverrides, useFakes } from "@/test/fakes"
import { mcpCall, mcpRequest } from "@/test/mcp"
import { ciCheck, MINUTE, pullBench, oneMachine } from "@/test/pulls"

import { startPullCare } from "./care"
import { failuresOf } from "./failures"
import { listOpenPulls } from "./list"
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
async function fixing(data: Parameters<typeof bench.repo>[0] = {}) {
  const at = await setUp({}, data)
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
    // The press stays wanted: the fixer gets it green.
    expect((await bench.run(repo.id)).state).not.toBe("merged")
    expect(merges()).toEqual([])
    await bench.pass()
    await finishes(repo, {
      checks: [ciCheck("passed", "preview"), ciCheck("passed")],
    })
    expect((await bench.run(repo.id)).state).toBe("merged")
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
    expect(await bench.run(repo.id)).toMatchObject({
      state: "checking",
      blockedOn: expect.stringContaining("required review"),
    })
    expect(merges()).toEqual([])
  })

  it("tries once more when the forge refuses, then says why", async () => {
    const { repo } = await setUp({ checks: [ciCheck("passed")] })
    fakes.forge.refuseMerge = true
    await pressed(repo)
    expect(await bench.run(repo.id)).toMatchObject({
      state: "checking",
      blockedOn: null,
    })
    await bench.pass(3)
    const run = await bench.run(repo.id)
    expect(run.state).toBe("checking")
    expect(run.blockedOn).toContain("twice in a row")
    expect(run.blockedOn).toContain("The forge said no.")
    // Still wanted: it merges once the forge lets it.
    fakes.forge.refuseMerge = false
    await bench.pass(11)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("gives the fixer what the refusal was about", async () => {
    fakes.forge.history = { own: ["test"], merged: [] }
    const { repo, open } = await setUp({ checks: [ciCheck("passed")] })
    fakes.forge.refuseMerge = true
    await pressed(repo)
    fakes.forge.refuseMerge = false
    open.mergeable = false
    // Both sides changed the file that the session then changes.
    for (const side of ["main", "main...topic-1"]) {
      fakes.forge.diffs.set(`${repo.fullName}:${side}`, {
        files: ["src/sync.ts"],
        additions: 1,
        deletions: 1,
      })
    }
    await bench.pass(3)
    await bench.pass()
    expect(bench.sessions()).toHaveLength(1)
    open.mergeable = true
    await finishes(repo)
    expect((await bench.run(repo.id)).state).toBe("merged")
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
    ["touches a file with secrets", { files: [".github/ci.env"] }],
    [
      "touches another protected path",
      { files: [".github/workflows/ci.yml", "infra/main.tf"] },
    ],
  ])("does not merge when the fixer %s", async (_what, push) => {
    const { repo } = await setUp({}, { protectedPaths: ["infra/**"] })
    await press(repo, { fix: true })
    await bench.pass()
    await finishes(repo, push)
    const run = await bench.run(repo.id)
    expect(run.state).toBe("stopped")
    expect(run.outcome).toContain("Not merged.")
    expect(bench.calls("advanceBranch")).toEqual([])
    expect(merges()).toEqual([])
  })

  describe("where the fixer changed a workflow", () => {
    const ci = ".github/workflows/ci.yml"
    const said = "KAIDO-NOTE\nProtected: ci.yml needs Node 24.\nCause: Node."
    const card = async (repo: Repo) => {
      await readPulls(test.db, bench.now())
      return (await listOpenPulls(test.db, repo.orgId, {}, bench.now()))
        .items[0]!
    }

    it("adds it to the pull request, and merges at one more press", async () => {
      const { repo } = await fixing({ judgeWorkflows: false })
      expect(bench.sessions()[0]!.run.task).toContain("make it yourself")
      const { sha } = await finishes(repo, { files: [ci, "a.ts"], said })
      expect(bench.calls("advanceBranch")).toMatchObject([
        { args: ["topic-1", sha] },
      ])
      expect(merges()).toEqual([])
      expect(await bench.run(repo.id)).toMatchObject({
        state: "passed",
        outcome: expect.stringContaining("then press Merge"),
        protectedFiles: [ci],
      })
      expect(await card(repo)).toMatchObject({
        ready: true,
        protectedChange: "Changes ci.yml (protected): needs Node 24.",
      })
      await pressed(repo, { head: sha })
      expect(merges()).toMatchObject([{ args: [1, sha, expect.anything()] }])
    })

    it("takes that press while its checks still run", async () => {
      const { repo } = await fixing({ judgeWorkflows: false })
      const { sha } = await bench.push(repo.id, {
        files: [ci],
        said,
        checks: [ciCheck("pending")],
      })
      await bench.pass()
      expect(await card(repo)).toMatchObject({
        fixer: { asks: true },
        waitsFor: "Waits for its checks and for one press on Merge",
      })
      expect(await press(repo, { head: sha, fix: true })).toMatchObject({
        ok: true,
        already: false,
      })
      fakes.forge.checks.set(sha, [ciCheck("passed")])
      await bench.pass(3)
      expect(merges()).toHaveLength(1)
    })

    it("still waits after a later session changed only code", async () => {
      const { repo } = await fixing({ judgeWorkflows: false })
      await finishes(repo, {
        files: [ci],
        said,
        checks: [ciCheck("failed", "lint")],
      })
      await bench.pass()
      expect(bench.sessions()).toHaveLength(2)
      await finishes(repo)
      expect(merges()).toEqual([])
      expect(await bench.run(repo.id)).toMatchObject({
        state: "passed",
        protectedFiles: [ci],
        protectedWhy: "ci.yml needs Node 24.",
      })
    })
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

describe("checks that wait for a machine", () => {
  const queued = (name = "test"): ForgeCheckRun => ({
    ...ciCheck("pending", name),
    queued: true,
  })
  const set = (...checks: ForgeCheckRun[]) =>
    fakes.forge.checks.set("sha:topic-1", checks)
  const card = async (repo: Repo) => {
    await test.db.pullRequestSnapshot.deleteMany()
    await readPulls(test.db, bench.now())
    const { items } = await listOpenPulls(test.db, repo.orgId, {}, bench.now())
    return items[0]
  }

  it("keep a merge asked for through a long queue", async () => {
    const { repo } = await setUp({ checks: [queued()] })
    await press(repo)
    for (let hour = 0; hour < 5; hour++) await bench.pass(60)
    expect((await bench.run(repo.id)).state).toBe("checking")
    expect(await card(repo)).toMatchObject({
      waitsFor: "Its tests wait for a free machine. Then it merges.",
      needsYou: false,
    })
    set(ciCheck("pending"))
    await bench.pass()
    await bench.pass(50)
    expect((await bench.run(repo.id)).state).toBe("checking")
    set(ciCheck("passed"))
    await bench.pass()
    expect((await bench.run(repo.id)).state).toBe("merged")
    const events = timelineOf(await bench.run(repo.id)).map((e) => e.event)
    expect(events.filter((e) => /wait for a/.test(e))).toHaveLength(2)
  })

  it("keep a merge while one machine does them one by one", async () => {
    const names = ["one", "two", "three", "four", "five"]
    const { repo } = await setUp({ checks: [queued()] })
    await press(repo)
    const from = bench.now()
    for (let i = 0; i < 28; i++) {
      set(...oneMachine(names, { from, now: bench.now(), minutes: 25 }))
      await bench.pass(5)
    }
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("need a person when one runs too long, and end a merge when one never shows", async () => {
    const { repo } = await setUp({ checks: [queued()] })
    await press(repo)
    await bench.pass(120)
    set(ciCheck("pending"), queued("other"))
    await bench.pass()
    await bench.pass(61)
    expect(await bench.run(repo.id)).toMatchObject({
      state: "checking",
      blockedOn: "The checks did not finish in time.",
    })
    expect(await card(repo)).toMatchObject({ needsYou: true })

    const other = await setUp(
      { checks: [queued("other")] },
      { requiredChecks: ["test"] },
    )
    await press(other.repo)
    set(ciCheck("passed", "other"))
    await bench.pass()
    await bench.pass(61)
    expect((await bench.run(other.repo.id)).state).toBe("stopped")
  })

  it("keep a merge whose required check needs a queued one", async () => {
    const required = { requiredChecks: ["test"] }
    const { repo } = await setUp({ checks: [queued("build")] }, required)
    await press(repo)
    for (let hour = 0; hour < 5; hour++) await bench.pass(60)
    expect(await bench.run(repo.id)).toMatchObject({
      state: "checking",
      awaits: { names: ["test"], queued: true },
    })
    set(ciCheck("passed", "build"), ciCheck("passed"))
    await bench.pass()
    expect((await bench.run(repo.id)).state).toBe("merged")

    const never = await setUp({ checks: [queued("build")] }, required)
    await press(never.repo)
    await bench.pass(3 * 24 * 60 + 1)
    const run = await bench.run(never.repo.id)
    expect(run.state).toBe("stopped")
    expect(run.outcome).toContain("No machine picked its tests up")
  })

  it("need a person after 3 days, and the merge stays asked", async () => {
    const { repo } = await setUp({ checks: [queued()] })
    await press(repo)
    await bench.pass(3 * 24 * 60 - 5)
    expect((await bench.run(repo.id)).blockedOn).toBeNull()
    await bench.pass(6)
    expect((await bench.run(repo.id)).blockedOn).toContain(
      "No machine picked its tests up",
    )
    expect(await card(repo)).toMatchObject({ needsYou: true })
    set(ciCheck("passed"))
    fakes.forge.commits.set(`${repo.fullName}:sha:topic-1...main`, [])
    await bench.pass(11)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })
})

describe("a merge whose checks came in after their time", () => {
  const set = (sha: string, ...checks: ForgeCheckRun[]) =>
    fakes.forge.checks.set(sha, checks)
  /** What is on main is in this commit. */
  const upToDate = (repo: Repo, sha: string) =>
    fakes.forge.commits.set(`${repo.fullName}:${sha}...main`, [])
  /** Kaido's own merge of main into the branch. */
  const byKaido = (repo: Repo, number: number, by = "kaido-test[bot]") => {
    const to = `merged:topic-${number}`
    const commit: ForgeCommit = {
      sha: to,
      author: by,
      committer: "web-flow",
      verified: true,
      message: "Merge main",
    }
    for (const from of [`sha:topic-${number}`, "main"]) {
      fakes.forge.commits.set(`${repo.fullName}:${from}...${to}`, [commit])
    }
  }
  const cards = async (repo: Repo) => {
    await test.db.pullRequestSnapshot.deleteMany()
    await readPulls(test.db, bench.now())
    const listed = await listOpenPulls(test.db, repo.orgId, {}, bench.now())
    return new Map(listed.items.map((item) => [item.number, item]))
  }
  /** So many that were pressed and had their time. */
  async function late(count = 1) {
    await test.db.githubApp.deleteMany()
    await makeGithubApp(test.db)
    const { repo } = await setUp({ checks: [ciCheck("pending")] })
    for (let number = 1; number <= count; number++) {
      if (number > 1) {
        bench.open(repo.fullName, number, { checks: [ciCheck("pending")] })
      }
      await press(repo, { number, head: `sha:topic-${number}` })
      byKaido(repo, number)
    }
    await bench.pass(65)
    for (let number = 1; number <= count; number++) {
      expect(await bench.run(repo.id, number)).toMatchObject({
        state: "checking",
        blockedOn: "The checks did not finish in time.",
        stuck: { code: "late" },
      })
    }
    return repo
  }

  it("goes on where it was tested on the newest code", async () => {
    const repo = await late()
    await bench.pass(11)
    expect((await bench.run(repo.id)).state).toBe("checking")
    set("sha:topic-1", ciCheck("passed"))
    upToDate(repo, "sha:topic-1")
    await bench.pass(11)
    expect((await bench.run(repo.id)).state).toBe("merged")
    expect(bench.calls("mergeBranch")).toEqual([])
  })

  it("is tested again one at a time, and the next says so", async () => {
    const repo = await late(2)
    // The first one is looked at first.
    await test.db.pullRun.updateMany({
      where: { repoId: repo.id, prNumber: 1 },
      data: { updatedAt: new Date(bench.now().getTime() - MINUTE) },
    })
    set("sha:topic-1", ciCheck("passed"))
    set("sha:topic-2", ciCheck("passed"))
    set("merged:topic-1", ciCheck("pending"))
    set("merged:topic-2", ciCheck("passed"))
    await bench.pass(11)
    expect(await bench.run(repo.id, 1)).toMatchObject({
      headSha: "merged:topic-1",
      blockedOn: null,
    })
    expect(bench.calls("mergeBranch")).toHaveLength(1)
    expect((await cards(repo)).get(2)).toMatchObject({
      waitsFor: "Its checks are in. It goes on by itself when its turn comes.",
      needsYou: false,
      fixer: { state: "checking", stuck: false },
    })
    expect(merges()).toEqual([])

    set("merged:topic-1", ciCheck("passed"))
    upToDate(repo, "merged:topic-1")
    upToDate(repo, "merged:topic-2")
    await bench.pass(3)
    expect((await bench.run(repo.id, 1)).state).toBe("merged")
    await bench.pass(11)
    await bench.pass(3)
    expect((await bench.run(repo.id, 2)).state).toBe("merged")
    expect(merges().map(({ args }) => args[1])).toEqual([
      "merged:topic-1",
      "merged:topic-2",
    ])
  })

  it("asks once for the permission to bring in a workflow change", async () => {
    const repo = await late(2)
    for (const number of [1, 2]) {
      set(`sha:topic-${number}`, ciCheck("passed"))
      set(`merged:topic-${number}`, ciCheck("passed"))
      upToDate(repo, `merged:topic-${number}`)
    }
    // The switch is for what a pull request changes itself.
    await test.db.repo.update({
      where: { id: repo.id },
      data: { mergeWorkflows: false },
    })
    fakes.forge.guardsBranches = true
    fakes.forge.workflows = false
    for (let i = 0; i < 3; i++) await bench.pass(11)
    const shown = [...(await cards(repo)).values()]
    expect(shown.filter((item) => item.needsYou)).toMatchObject([
      { block: { code: "permission" } },
    ])
    expect(shown.filter((item) => !item.needsYou)).toMatchObject([
      { waitsFor: expect.stringContaining("when its turn comes") },
    ])
    expect(merges()).toEqual([])

    fakes.forge.workflows = true
    for (let i = 0; i < 6; i++) await bench.pass(11)
    expect((await bench.run(repo.id, 1)).state).toBe("merged")
    expect((await bench.run(repo.id, 2)).state).toBe("merged")
  })

  describe("with a change to protected files", () => {
    const CI = ".github/workflows/ci.yml"
    /** What the pull request itself changes, before and with the newest main. */
    async function changing(
      before: string | null,
      after: string | null,
      path = CI,
    ) {
      const repo = await late()
      const diff = (head: string, patch: string | null) =>
        fakes.forge.diffs.set(`${repo.fullName}:main...${head}`, {
          files: ["src/a.ts", path],
          additions: 1,
          deletions: 1,
          changes: [
            { path: "src/a.ts", patch: head },
            { path, patch },
          ],
        })
      diff("topic-1", before)
      diff("merged:topic-1", after)
      fakes.forge.patches.set(`${repo.fullName}#1`, [{ path, patch: after }])
      await test.db.repo.update({
        where: { id: repo.id },
        data: { protectedPaths: ["infra/**"] },
      })
      set("sha:topic-1", ciCheck("passed"))
      set("merged:topic-1", ciCheck("passed"))
      upToDate(repo, "merged:topic-1")
      await bench.pass(11)
      await bench.pass(3)
      return repo
    }

    it("merges without another press where that is still the same", async () => {
      const repo = await changing(
        "@@ -1,2 +1,2 @@ jobs:\n a\n+b",
        "@@ -9,2 +9,2 @@ on:\n a\n+b",
      )
      expect((await bench.run(repo.id)).state).toBe("merged")
    })

    it.each<[string, string | null, string | null, string]>([
      ["is another one", "@@ -1 +1 @@\n+a", "@@ -1 +1 @@\n+b", CI],
      ["is another one", "@@ -1 +1 @@\n+a", "@@ -1 +1 @@\n+b", "infra/a.tf"],
      ["is not shown", null, null, CI],
    ])("asks for another press where it %s", async (_, before, after, path) => {
      const repo = await changing(before, after, path)
      expect(merges()).toEqual([])
      expect(await bench.run(repo.id)).toMatchObject({
        state: "passed",
        headSha: "merged:topic-1",
        protectedFiles: [path],
        outcome: expect.stringContaining("press Merge"),
      })
      expect((await cards(repo)).get(1)).toMatchObject({
        needsYou: true,
        protectedChange: expect.stringContaining("main"),
      })
      await press(repo, { head: "merged:topic-1" })
      await bench.pass(3)
      expect((await bench.run(repo.id)).state).toBe("merged")
    })

    it("asks for another press where it is too large to compare", async () => {
      const repo = await late()
      fakes.forge.diffs.set(`${repo.fullName}:main...merged:topic-1`, {
        files: Array.from({ length: 300 }, (_, i) => `src/${i}.ts`),
        additions: 1,
        deletions: 1,
      })
      set("sha:topic-1", ciCheck("passed"))
      set("merged:topic-1", ciCheck("passed"))
      upToDate(repo, "merged:topic-1")
      await bench.pass(11)
      await bench.pass(3)
      expect(merges()).toEqual([])
      expect((await bench.run(repo.id)).outcome).toContain("press Merge")
    })
  })

  it("goes back to the fixer when they fail", async () => {
    const repo = await late()
    set("sha:topic-1", ciCheck("failed"))
    await bench.pass(11)
    await bench.pass()
    expect((await bench.run(repo.id)).state).toBe("running")
  })

  it("waits while fixing is off, and goes on once it is on again", async () => {
    const repo = await late()
    const turn = (fixingEnabled: boolean) =>
      test.db.repo.update({ where: { id: repo.id }, data: { fixingEnabled } })
    await turn(false)
    set("sha:topic-1", ciCheck("passed"))
    set("merged:topic-1", ciCheck("passed"))
    upToDate(repo, "merged:topic-1")
    await bench.pass(11)
    expect((await bench.run(repo.id)).blockedOn).toContain("older code")
    expect(bench.calls("mergeBranch")).toEqual([])
    await turn(true)
    await bench.pass(11)
    await bench.pass(3)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("is a person's again where main moves each time", async () => {
    const repo = await late()
    set("sha:topic-1", ciCheck("passed"))
    set("merged:topic-1", ciCheck("passed"))
    fakes.forge.commits.set(
      `${repo.fullName}:merged:topic-1...merged:topic-1`,
      [
        {
          sha: "again",
          author: "kaido-test[bot]",
          committer: "web-flow",
          verified: true,
          message: "Merge main",
        },
      ],
    )
    fakes.forge.commits.set(`${repo.fullName}:main...merged:topic-1`, null)
    await bench.pass(11)
    for (let i = 0; i < 6; i++) await bench.pass(3)
    expect(await bench.run(repo.id)).toMatchObject({
      state: "stopped",
      outcome: expect.stringContaining("main moved each time"),
    })
    expect(bench.calls("mergeBranch")).toHaveLength(3)
    expect(merges()).toEqual([])
  })

  it.each<[string, string, (repo: Repo) => unknown]>([
    [
      "somebody pushed to it",
      "Somebody else pushed to it.",
      (repo) => {
        fakes.forge.heads.set(`${repo.fullName}:topic-1`, "other")
        set("other", ciCheck("passed"))
      },
    ],
    [
      "somebody pushed as main was brought in",
      "Somebody else pushed to it.",
      (repo) => byKaido(repo, 1, "sam"),
    ],
    [
      "a step comes first by now",
      "Set the key first.",
      (repo) =>
        test.db.pullRun.updateMany({
          where: { repoId: repo.id },
          data: { holdWhy: "Set the key first." },
        }),
    ],
    [
      "the fixer changed protected files",
      "press Merge",
      (repo) =>
        test.db.pullRun.updateMany({
          where: { repoId: repo.id },
          data: { protectedFiles: [".github/workflows/ci.yml"] },
        }),
    ],
    [
      "others merge into its branch",
      "may not bring that in",
      (repo) =>
        test.db.repo.update({
          where: { id: repo.id },
          data: { targetBranch: "topic-1" },
        }),
    ],
  ])("does not merge where %s", async (_, says, change) => {
    const repo = await late()
    set("sha:topic-1", ciCheck("passed"))
    set("merged:topic-1", ciCheck("passed"))
    upToDate(repo, "merged:topic-1")
    await change(repo)
    await bench.pass(11)
    await bench.pass(3)
    await bench.pass(11)
    expect(merges()).toEqual([])
    const { outcome, blockedOn } = await bench.run(repo.id)
    expect(outcome ?? blockedOn).toContain(says)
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
    const again = await press(repo, { head: sha, mcp: true })
    expect(!again.ok && again.message).toContain("never ran on it: test")
    expect(merges()).toEqual([])
  })
})

describe("an expected check whose job was renamed", () => {
  const path = ".github/workflows/ci.yml"
  const job = (name: string) =>
    `on: pull_request\njobs:\n  unit:\n    name: ${name}\n    runs-on: x\n`
  const at = (before: string, after: string) => ({
    [path]: { before: job(before), after: job(after) },
  })

  /** The fixer's commit, where the base branch has `base` by then. */
  async function solved(base: string, checks: ForgeCheckRun[]) {
    const { repo } = await setUp({ checks: [ciCheck("failed")] })
    await press(repo, { fix: true })
    await bench.pass()
    const { sha } = await bench.push(repo.id, { checks })
    const { textsAt } = fakes.forge
    textsAt.set("sha:topic-1", at("test", "test"))
    textsAt.set(sha, at(base, base))
    textsAt.set("main", at(base, base))
    await bench.pass()
    await bench.pass(3)
    return repo
  }

  it("is not waited for once the job ran under its new name", async () => {
    const repo = await solved("unit tests", [ciCheck("passed", "unit tests")])
    expect((await bench.run(repo.id)).state).toBe("merged")
    expect(merges()).toHaveLength(1)
  })

  it("blocks while the job did not run under its new name", async () => {
    const repo = await solved("unit tests", [ciCheck("passed", "lint")])
    expect((await bench.run(repo.id)).state).toBe("checking")
    await bench.pass(61)
    expect((await bench.run(repo.id)).outcome).toContain("never ran: test")
    expect(merges()).toEqual([])
  })

  it("blocks where the job still has its name", async () => {
    const repo = await solved("test", [ciCheck("passed", "lint")])
    await bench.pass(61)
    expect((await bench.run(repo.id)).outcome).toContain("never ran: test")
    expect(merges()).toEqual([])
  })

  it("does not merge where nothing ran at all", async () => {
    const repo = await solved("unit tests", [])
    await bench.pass(61)
    expect((await bench.run(repo.id)).state).toBe("stopped")
    expect(merges()).toEqual([])
  })

  it("waits while the workflows cannot be read", async () => {
    fakes.forge.refuseTexts = true
    fakes.forge.textsAt.clear()
    const { repo } = await setUp({ checks: [ciCheck("failed")] })
    await press(repo, { fix: true })
    await bench.pass()
    await finishes(repo, { checks: [ciCheck("passed", "unit tests")] })
    expect(await bench.run(repo.id)).toMatchObject({
      state: "checking",
      error: "The forge did not answer.",
    })
  })
})

describe("what Renovate says about its own commits", () => {
  const age = "renovate/stability-days"
  const passed = [ciCheck("passed", "checks")]

  /** Its lock file update, as Renovate left it; the fixer adds a commit. */
  async function update(
    state: ForgeCheckRun["state"],
    pull: Parameters<typeof bench.open>[2] = {},
  ) {
    const { repo, open } = await setUp({
      author: "renovate[bot]",
      title: "Lock file maintenance",
      checks: [ciCheck("failed", "checks"), ciCheck(state, age)],
      ...pull,
    })
    await press(repo, { fix: true })
    await bench.pass()
    const { sha } = await bench.push(repo.id, { checks: passed })
    await bench.pass()
    open.mergeable = true
    return { repo, sha }
  }
  const card = async (repo: Repo) => {
    await test.db.pullRequestSnapshot.deleteMany()
    await readPulls(test.db, bench.now())
    const { items } = await listOpenPulls(test.db, repo.orgId, {}, bench.now())
    return items[0]
  }

  it("is not waited for on the fixer's commit", async () => {
    const { repo, sha } = await update("passed")
    await bench.pass(3)
    expect((await bench.run(repo.id)).state).toBe("merged")
    expect(merges()).toMatchObject([{ args: [1, sha, {}] }])
  })

  it("is not waited for where only what ran before tells", async () => {
    fakes.forge.history = { own: ["checks", age], merged: [] }
    const { repo } = await update("passed", {
      mergeable: false,
      checks: [ciCheck("passed", age)],
    })
    await bench.pass(3)
    expect((await bench.run(repo.id)).state).toBe("merged")

    fakes.forge.history = { own: null, merged: [["checks", age], [age], [age]] }
    const other = await update("passed", { mergeable: false, checks: [] })
    await bench.pass(3)
    expect((await bench.run(other.repo.id)).state).toBe("merged")
  })

  it("lets a run go on that waited for it before", async () => {
    const { repo } = await update("passed")
    // As the version before left it, forty minutes in.
    await test.db.pullRun.updateMany({
      data: { checkingAt: new Date(+bench.now() - 40 * MINUTE) },
    })
    await bench.pass()
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("comes to the person at once where the wait was not over", async () => {
    const { repo, sha } = await update("pending")
    await bench.pass()
    expect((await card(repo))?.waitsFor).toBe(
      `Merges once these have passed: ${age}`,
    )
    await bench.pass(3)
    expect(merges()).toEqual([])
    expect(await card(repo)).toMatchObject({
      ready: false,
      fixer: {
        state: "stopped",
        missing: [age],
        outcome: expect.stringContaining("Renovate still held this update"),
      },
    })
    // The one press it takes.
    await press(repo, { head: sha, acceptMissing: [age] })
    await bench.pass()
    await bench.pass(3)
    expect(merges()).toMatchObject([{ args: [1, sha, {}] }])
  })

  describe("while the update is not old enough", () => {
    const HOUR = 60
    const bot = (at: Date): ForgeCommit => ({
      sha: "sha:topic-1",
      author: "renovate[bot]",
      committer: "web-flow",
      verified: true,
      message: "Update",
      at,
    })
    /** The bot committed two hours ago, and then the fixer. */
    async function young(data: Parameters<typeof bench.repo>[0] = {}) {
      const { repo, open } = await setUp(
        {
          author: "renovate[bot]",
          isBot: true,
          title: "Update kit",
          checks: [ciCheck("failed", "checks"), ciCheck("pending", age)],
        },
        data,
      )
      const pushed = new Date(+bench.now() - 2 * HOUR * MINUTE)
      await press(repo, { fix: true })
      await bench.pass()
      const { sha } = await bench.push(repo.id, { checks: passed })
      fakes.forge.commits.set(`${repo.fullName}:main...${sha}`, [
        bot(pushed),
        { ...bot(bench.now()), sha, author: "claude", committer: "claude" },
      ])
      await bench.pass()
      return { repo, open, sha, pushed }
    }

    it("waits a day from the bot's commit, then merges", async () => {
      const { repo, sha, pushed } = await young()
      await bench.pass(3)
      expect(await card(repo)).toMatchObject({
        needsYou: false,
        state: { state: "waiting", reason: "update_age" },
        goesOnAt: new Date(+pushed + 24 * HOUR * MINUTE).toISOString(),
        fixer: { state: "checking", missing: [age] },
      })
      await bench.pass(21 * HOUR)
      expect(merges()).toEqual([])
      await bench.pass(HOUR)
      expect(merges()).toMatchObject([{ args: [1, sha, {}] }])
      expect((await bench.run(repo.id)).state).toBe("merged")
    })

    it("counts from the newest release where the lock file names it", async () => {
      const { repo } = await setUp()
      await test.db.pullRun.deleteMany()
      fakes.forge.openPulls.clear()
      const name = repo.fullName
      await test.db.repo.update({
        where: { id: repo.id },
        data: { private: false },
      })
      fakes.forge.repositories = [
        { fullName: name, private: false, archived: false },
      ]
      bench.open(name, 1, {
        author: "renovate[bot]",
        checks: [ciCheck("failed", "checks"), ciCheck("pending", age)],
      })
      fakes.forge.diffs.set(`${name}:main...topic-1`, {
        files: ["pnpm-lock.yaml"],
        changes: [
          { path: "pnpm-lock.yaml", patch: "@@ -1 +1 @@\n+  kit@2.0.0:" },
        ],
        additions: 1,
        deletions: 0,
      })
      const released = new Date(+bench.now() - 23 * HOUR * MINUTE)
      overrides.npm = async () =>
        Response.json({ time: { "2.0.0": released.toISOString() } })
      await press(repo, { fix: true })
      await bench.pass()
      const { sha } = await bench.push(repo.id, { checks: passed })
      fakes.forge.commits.set(`${name}:main...${sha}`, [
        bot(bench.now()),
        { ...bot(bench.now()), sha, author: "claude", committer: "claude" },
      ])
      await bench.pass()
      await bench.pass(3)
      expect((await card(repo))?.goesOnAt).toBe(
        new Date(+released + 24 * HOUR * MINUTE).toISOString(),
      )
      await bench.pass(HOUR)
      expect((await bench.run(repo.id)).state).toBe("merged")
    })

    it("waits as long as the repository's settings say", async () => {
      const { repo, pushed } = await young()
      fakes.forge.texts.set(`${repo.fullName}:renovate.json`, {
        before: null,
        after: '{ "minimumReleaseAge": "3 days" }',
      })
      await bench.pass(3)
      expect((await card(repo))?.goesOnAt).toBe(
        new Date(+pushed + 72 * HOUR * MINUTE).toISOString(),
      )
    })

    it("waits as long as a preset says", async () => {
      const { repo, pushed } = await young()
      const { texts } = fakes.forge
      const text = (after: string) => ({ before: null, after })
      texts.set(
        `${repo.fullName}:renovate.json`,
        text('{ "extends": ["github>acme/presets"] }'),
      )
      texts.set(
        "acme/presets:default.json",
        text('{ "minimumReleaseAge": "14 days" }'),
      )
      await bench.pass(3)
      expect((await card(repo))?.goesOnAt).toBe(
        new Date(+pushed + 14 * 24 * HOUR * MINUTE).toISOString(),
      )
    })

    it("asks at once where a preset cannot be read", async () => {
      const { repo } = await young()
      fakes.forge.texts.set(`${repo.fullName}:renovate.json`, {
        before: null,
        after: '{ "extends": ["gitlab>acme/presets"] }',
      })
      await bench.pass(3)
      expect(merges()).toEqual([])
      expect(await card(repo)).toMatchObject({
        state: { state: "needs_you", reason: "merge" },
      })
    })

    it.each([true, false])(
      "counts what the fixer added (public: %s)",
      async (isPublic) => {
        const { repo, sha } = await young({ private: !isPublic })
        const name = repo.fullName
        fakes.forge.repositories = [
          { fullName: name, private: !isPublic, archived: false },
        ]
        const added = bench.now()
        const released = new Date(+added - 5 * MINUTE)
        overrides.npm = async () =>
          Response.json({ time: { "1.0.0": released.toISOString() } })
        const branch = sha.replace("sha:", "")
        for (const from of ["main", "topic-1"]) {
          fakes.forge.diffs.set(`${name}:${from}...${branch}`, {
            files: ["pnpm-lock.yaml"],
            changes: [
              { path: "pnpm-lock.yaml", patch: "@@ -1 +1 @@\n+  ui@1.0.0:" },
            ],
            additions: 1,
            deletions: 0,
          })
        }
        await bench.pass(3)
        const { timeline } = await bench.run(repo.id)
        const pushed = (timeline as { event: string; at: string }[]).find(
          ({ event }) => event === "Commits added",
        )!
        const from = isPublic ? released : new Date(pushed.at)
        expect((await card(repo))?.goesOnAt).toBe(
          new Date(+from + 24 * HOUR * MINUTE).toISOString(),
        )
        await bench.pass(20 * HOUR)
        expect(merges()).toEqual([])
        await bench.pass(4 * HOUR)
        expect(merges()).toMatchObject([{ args: [1, sha, {}] }])
      },
    )

    it("asks at once where they are not understood", async () => {
      const { repo } = await young()
      fakes.forge.texts.set(`${repo.fullName}:renovate.json`, {
        before: null,
        after: '{ "minimumReleaseAge": "a while" }',
      })
      await bench.pass(3)
      expect(await card(repo)).toMatchObject({
        state: { state: "needs_you", reason: "merge" },
        ask: { recommended: { action: "merge" } },
        fixer: { state: "stopped", missing: [age] },
      })
    })

    it("leaves conflicts for when the wait is over", async () => {
      const { repo, open } = await young()
      await bench.pass(3)
      open.mergeable = false
      await bench.pass(20)
      expect(bench.sessions()).toHaveLength(1)
      expect((await card(repo))?.state.reason).toBe("update_age")
      await bench.pass(23 * HOUR)
      await bench.pass()
      expect(bench.sessions()).toHaveLength(2)
    })

    it("merges sooner where a person says so for this commit", async () => {
      const { repo, sha } = await young()
      await bench.pass(3)
      await press(repo, { head: sha, fix: true })
      await bench.pass()
      expect(merges()).toEqual([])
      const now = { head: sha, fix: true, acceptMissing: [age] }
      expect(await press(repo, now)).toMatchObject({ ok: true })
      await bench.pass()
      expect(merges()).toMatchObject([{ args: [1, sha, {}] }])
    })

    it("does not call the bot's own open check late", async () => {
      const { repo } = await setUp({
        author: "renovate[bot]",
        checks: [...passed, ciCheck("pending", age)],
      })
      fakes.forge.commits.set(`${repo.fullName}:main...sha:topic-1`, [
        bot(bench.now()),
      ])
      await press(repo, { fix: true })
      await bench.pass(5)
      await bench.pass(5 * HOUR)
      expect(await card(repo)).toMatchObject({
        state: { state: "waiting", reason: "update_age" },
      })
      fakes.forge.checks.set("sha:topic-1", [...passed, ciCheck("passed", age)])
      await bench.pass(11)
      expect((await bench.run(repo.id)).state).toBe("merged")
    })
  })

  it("still counts on its own commit", async () => {
    const { repo } = await setUp({
      checks: [...passed, ciCheck("pending", age)],
    })
    await press(repo, { fix: true })
    await bench.pass(5)
    expect((await bench.run(repo.id)).state).toBe("checking")
    expect((await card(repo))?.waitsFor).toBe(
      "Merges once its checks have passed",
    )
    expect(merges()).toEqual([])
  })

  it("does not hide another check that is missing", async () => {
    const { repo } = await update("passed", {
      checks: [
        ciCheck("failed", "checks"),
        ciCheck("passed", "build"),
        ciCheck("passed", age),
      ],
    })
    await bench.pass(5)
    expect((await bench.run(repo.id)).state).toBe("checking")
    expect((await card(repo))?.waitsFor).toBe(
      "Merges once these have passed: build",
    )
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
    const onScreen = await press(repo, { head: sha })
    expect(!onScreen.ok && onScreen.message).toContain("changed since you")
    const refused = await press(repo, { head: sha, mcp: true })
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

  /** One press on a conflicting one, whose fix has the given checks. */
  async function solved(
    checks: ReturnType<typeof ciCheck>[],
    seen: ReturnType<typeof ciCheck>[] = preview,
  ) {
    const { repo, open } = await setUp({ checks: seen, mergeable: false })
    await press(repo, { fix: true })
    await bench.pass()
    const { sha } = await bench.push(repo.id, { checks })
    await bench.pass()
    open.mergeable = true
    await bench.pass(3)
    return { repo, sha }
  }

  it.each([
    ["its own earlier commit", { own: ["preview", "test"], merged: [] }],
    [
      "most merged before it",
      {
        own: null,
        // Only some changes set off "docs".
        merged: [["preview", "test"], ["preview", "test", "docs"], []],
      },
    ],
  ])("merges at one press once what ran on %s passed", async (_, history) => {
    fakes.forge.history = history
    const { repo, sha } = await solved([...preview, ciCheck("passed")])
    expect((await bench.run(repo.id)).state).toBe("merged")
    expect(merges()).toMatchObject([{ args: [1, sha, {}] }])
    // Its own checks may still be to come: they say nothing.
    expect(bench.calls("readCheckHistory")[0]!.args).toEqual([
      { number: 1, base: "main", except: sha },
    ])
  })

  it("stops and names an expected check that never runs", async () => {
    fakes.forge.history = { own: null, merged: [["preview", "test"]] }
    const { repo } = await solved(preview)
    expect((await bench.run(repo.id)).state).toBe("checking")
    await bench.pass(61)
    const run = await bench.run(repo.id)
    expect(run).toMatchObject({ state: "stopped", missingChecks: ["test"] })
    expect(run.outcome).toContain("never ran: test")
    expect(merges()).toEqual([])
  })

  it("does not merge while an expected check fails", async () => {
    fakes.forge.history = { own: null, merged: [["preview", "test"]] }
    const { repo } = await solved([...preview, ciCheck("failed")])
    expect((await bench.run(repo.id)).state).not.toBe("merged")
    expect(merges()).toEqual([])
  })

  it("stops where nothing tells which should run", async () => {
    const { repo, sha } = await solved(preview)
    const run = await bench.run(repo.id)
    expect(run.outcome).toContain("nothing merged before shows")
    expect(merges()).toEqual([])
    await pressed(repo, { head: sha })
    expect(merges()).toHaveLength(1)
  })

  it("waits while the forge does not tell, and never merges blind", async () => {
    fakes.forge.history = null
    const { repo } = await solved(preview)
    expect(await bench.run(repo.id)).toMatchObject({
      state: "checking",
      error: "The forge did not answer.",
    })
    await bench.pass(61)
    expect((await bench.run(repo.id)).outcome).toContain("Not merged.")
    expect(merges()).toEqual([])
  })

  it("merges without checks only where those before had none", async () => {
    fakes.forge.history = { own: null, merged: [[], []] }
    const bare = await solved([], [])
    expect((await bench.run(bare.repo.id)).state).toBe("merged")
    fakes.forge.history = { own: null, merged: [] }
    const unknown = await solved([], [])
    expect((await bench.run(unknown.repo.id)).outcome).toContain(
      "No checks ran",
    )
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

describe("a press that stays wanted", () => {
  const red = (why: string, name = "test") => {
    fakes.forge.failures.set(why, { step: `${name}: run`, output: why })
    return [{ ...ciCheck("failed", name), suiteId: why }]
  }
  const task = (at: number) => bench.sessions()[at]!.run.task

  /** The session at work pushes a commit with these checks. */
  async function tries(
    repo: Repo,
    checks: ReturnType<typeof ciCheck>[],
    said?: string,
  ) {
    await finishes(repo, { checks, said })
    // To the queue, and from there to a session.
    await bench.pass()
    await bench.pass()
  }

  async function begins(checks = red("one is not two")) {
    const at = await setUp({ checks })
    await press(at.repo, { fix: true })
    await bench.pass()
    return at
  }

  it("saves a failure with an emoji right where its text is cut", async () => {
    const { repo } = await begins(red(`${"x".repeat(199)}\u{1F600}`))
    expect(bench.sessions()).toHaveLength(1)
    const [failure] = failuresOf(await bench.run(repo.id))
    expect(failure!.checks[0]!.error).toBe("x".repeat(199))
  })

  it("goes on while the reason changes, and tells each try what was", async () => {
    const { repo } = await begins()
    await tries(repo, red("three is not four"), "I changed the sum.")
    expect(bench.sessions()).toHaveLength(2)
    expect(task(0)).not.toContain("Earlier tries")
    expect(task(1)).toContain("Earlier tries")
    expect(task(1)).toContain("one is not two")
    expect(task(1)).toContain("I changed the sum.")
    expect(task(1)).toContain("src/sync.ts")
    // Only as quoted data.
    expect(task(1)).toMatch(
      /<(untrusted-\w+) source="earlier failures">[^]*one is not two[^]*<\/\1>/,
    )
    await tries(repo, red("five is not six"))
    await tries(repo, red("lint", "lint"))
    expect(bench.sessions()).toHaveLength(4)
    await finishes(repo)
    expect((await bench.run(repo.id)).state).toBe("merged")
    expect(await test.db.pullRun.count()).toBe(1)
  })

  it("comes back when two tries fail for the same reason", async () => {
    const { repo } = await begins(red("took 3 ms: one is not two"))
    await tries(repo, red("took 5 ms: one is not two"))
    expect(bench.sessions()).toHaveLength(2)
    await tries(repo, red("took 9 ms: one is not two"))
    expect(bench.sessions()).toHaveLength(2)
    const run = await bench.run(repo.id)
    expect(run).toMatchObject({ state: "checking", merge: true })
    expect(run.blockedOn).toContain("twice in a row for the same reason: test")
    expect(run.blockedOn).toContain("one is not two")
    expect(merges()).toEqual([])
    // It waits, however long.
    await bench.pass(70)
    expect(bench.sessions()).toHaveLength(2)
    expect((await bench.run(repo.id)).state).toBe("checking")

    // One press goes on, with two new tries.
    const head = run.headSha
    expect(await press(repo, { fix: true, head })).toMatchObject({
      ok: true,
      runId: run.id,
      state: "queued",
    })
    await bench.pass()
    expect(bench.sessions()).toHaveLength(3)
    expect(task(2)).toContain("one is not two")
    await tries(repo, red("took 1 ms: one is not two"))
    expect(bench.sessions()).toHaveLength(4)
    await finishes(repo)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("stops for good reason however the failures differ", async () => {
    const { repo } = await begins()
    for (const why of ["a", "b", "c", "d", "e", "f", "g", "h"]) {
      if ((await bench.run(repo.id)).state !== "running") break
      await tries(repo, red(`${why} is undefined`))
    }
    expect(bench.sessions()).toHaveLength(6)
    expect((await bench.run(repo.id)).blockedOn).toContain("several times")
  })

  it("stops at once where something outside is in the way", async () => {
    const { repo } = await begins()
    const why = "The deploy key has expired. Make a new one in the settings."
    await finishes(repo, { said: `KAIDO-ABANDON: needs_person\n${why}` })
    expect(await bench.run(repo.id)).toMatchObject({
      state: "checking",
      merge: true,
      blockedOn: why,
    })
    await bench.pass(11)
    expect(bench.sessions()).toHaveLength(1)
    // Solved there and run again: it merges without another press.
    fakes.forge.checks.set("sha:topic-1", [ciCheck("passed")])
    await bench.pass(11)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("stops where the fixer says that a person must decide", async () => {
    const { repo } = await begins()
    await finishes(repo, { said: "KAIDO-LEFT: It should not be fixed." })
    expect(await bench.run(repo.id)).toMatchObject({
      state: "stopped",
      outcome: expect.stringContaining("Not merged."),
      note: "It should not be fixed.",
      blockedOn: null,
    })
    // Green for another reason is not their answer.
    fakes.forge.checks.set("sha:topic-1", [ciCheck("passed")])
    await bench.pass(11)
    await bench.pass(11)
    expect(merges()).toEqual([])
  })

  it("can be cancelled while it needs a person", async () => {
    const { repo } = await begins()
    const why = "The deploy key has expired."
    await finishes(repo, { said: `KAIDO-ABANDON: needs_person\n${why}` })
    const { id, blockedOn } = await bench.run(repo.id)
    expect(blockedOn).toBe(why)
    await cancelMerge(test.db, {
      orgId: repo.orgId,
      runId: id,
      by: "Kim",
      mcp: false,
      now: bench.now(),
    })
    fakes.forge.checks.set("sha:topic-1", [ciCheck("passed")])
    await bench.pass(11)
    expect((await bench.run(repo.id)).state).toBe("cancelled")
    expect(merges()).toEqual([])
  })

  it("takes a new press after the person pushed the fix themselves", async () => {
    const { repo } = await begins()
    await finishes(repo, {
      said: "KAIDO-ABANDON: needs_person\nThe key has expired.",
    })
    const stuck = await bench.run(repo.id)
    fakes.forge.heads.set(`${repo.fullName}:topic-1`, "sha:mine")
    fakes.forge.checks.set("sha:mine", [ciCheck("passed")])
    expect(await press(repo, { fix: true, head: "sha:mine" })).toMatchObject({
      ok: true,
    })
    expect(
      await test.db.pullRun.findUniqueOrThrow({ where: { id: stuck.id } }),
    ).toMatchObject({ state: "cancelled" })
    await bench.pass()
    await bench.pass(3)
    expect(merges()).toMatchObject([{ args: [1, "sha:mine", {}] }])
  })

  it("keeps no reason from the queue once it waits for checks", async () => {
    const { repo } = await setUp()
    fakes.fixer.signedIn = false
    await press(repo, { fix: true })
    await bench.pass()
    expect((await bench.run(repo.id)).blockedOn).toContain("not signed in")
    // They ran again, and passed this time.
    fakes.forge.checks.set("sha:topic-1", [ciCheck("passed")])
    await bench.pass()
    expect(await bench.run(repo.id)).toMatchObject({
      state: "checking",
      blockedOn: null,
    })
    await bench.pass(3)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("asks again more and more rarely where the forge keeps refusing", async () => {
    const { repo } = await setUp({ checks: [ciCheck("passed")] })
    fakes.forge.refuseMerge = true
    await pressed(repo)
    for (let i = 0; i < 4; i++) await bench.pass()
    const before = await bench.run(repo.id)
    expect(before.blockedOn).toContain("The forge said no.")
    const tried = merges().length
    for (let i = 0; i < 36; i++) await bench.pass(11)
    const after = await bench.run(repo.id)
    expect(after).toMatchObject({
      state: "checking",
      blockedOn: before.blockedOn,
      failures: before.failures,
      timeline: before.timeline,
    })
    // Six and a half hours: not each ten minutes, but not never.
    expect(merges().length - tried).toBeGreaterThan(3)
    expect(merges().length - tried).toBeLessThan(8)
    fakes.forge.refuseMerge = false
    for (let i = 0; i < 7; i++) await bench.pass(11)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("merges where a session that pushed nothing was right", async () => {
    const { repo } = await begins()
    fakes.fixer.set((await bench.run(repo.id)).sessionId!, {
      state: "turn_ended",
      lastMessage: { text: "It passes when it runs again." },
    })
    fakes.forge.checks.set("sha:topic-1", [ciCheck("passed")])
    await bench.pass()
    await bench.pass(3)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("solves conflicts that appear while the checks run", async () => {
    fakes.forge.history = { own: ["test"], merged: [] }
    const { repo, open } = await begins()
    await bench.push(repo.id, { checks: [ciCheck("pending")] })
    await bench.pass()
    open.mergeable = false
    await bench.pass(3)
    await bench.pass()
    expect(bench.sessions()).toHaveLength(2)
    expect(task(1)).toContain("it conflicts with its base branch")
    open.mergeable = true
    await finishes(repo)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("starts another session where one was lost, twice at most", async () => {
    const { repo } = await begins()
    const lose = async () => {
      await test.db.pullRun.updateMany({ data: { sessionId: null } })
      await bench.pass()
      await bench.pass()
    }
    await lose()
    expect(bench.sessions()).toHaveLength(2)
    await lose()
    expect(bench.sessions()).toHaveLength(2)
    expect((await bench.run(repo.id)).blockedOn).toContain(
      "The session was lost.",
    )
  })

  it("goes on after the person answered the fixer", async () => {
    const { repo } = await begins()
    const { sessionId } = await bench.run(repo.id)
    fakes.fixer.set(sessionId!, { state: "blocked", blockedOn: "Which one?" })
    await bench.pass()
    expect((await bench.run(repo.id)).state).toBe("blocked")
    fakes.fixer.set(sessionId!, { state: "working" })
    await bench.pass()
    await finishes(repo)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("waits for the checks that still run, so the fixer gets them all", async () => {
    const { repo } = await begins()
    const at = await bench.push(repo.id, {
      checks: [...red("lint", "lint"), ciCheck("pending")],
    })
    await bench.pass()
    await bench.pass(3)
    expect(bench.sessions()).toHaveLength(1)
    fakes.forge.checks.set(at.sha, [...red("lint", "lint"), ...red("sum")])
    await bench.pass()
    await bench.pass()
    expect(task(1)).toContain("lint: run")
    expect(task(1)).toContain("test: run")
  })

  it("does not fix what an assistant was not told to", async () => {
    const { repo } = await setUp({ checks: [ciCheck("pending")] })
    await press(repo, { mcp: true })
    fakes.forge.checks.set("sha:topic-1", [ciCheck("failed")])
    await bench.pass(3)
    expect((await bench.run(repo.id)).state).toBe("stopped")
    expect(bench.sessions()).toEqual([])
  })
})

describe("a button that no longer says what would happen", () => {
  it.each([
    ["Merge, and it turned red", {}, {}],
    [
      "Merge, and it conflicts and fails",
      { mergeable: false, checks: [ciCheck("failed")] },
      {},
    ],
    ["Merge without checks, and it turned red", {}, { acceptNoChecks: true }],
    ["Merge, and it has no checks", { checks: [] }, {}],
  ])("does nothing: %s", async (_, pull, flags) => {
    const { repo } = await setUp(pull)
    expect(await press(repo, flags)).toMatchObject({
      ok: false,
      message: expect.stringContaining("changed since you looked"),
    })
    expect(await test.db.pullRun.count()).toBe(0)
  })
})

describe("a press while a fix run has the branch", () => {
  const head = "claude/fix-1"
  const byKaido: ForgeCommit = {
    sha: "k",
    author: "kaido-test[bot]",
    committer: "web-flow",
    verified: true,
    message: "Merge main",
  }
  const bySession = (id: string): ForgeCommit => ({
    sha: id,
    author: "claude",
    committer: "claude",
    verified: true,
    message: `Fix it\n\nClaude-Session: https://claude.ai/code/${id}`,
  })
  /** What is on the branch since the press; `based`: also in the base. */
  function pushedSince(
    repo: Repo,
    commits: ForgeCommit[] | null,
    based: string[] = [],
  ) {
    const at = `${repo.fullName}:`
    fakes.forge.commits.set(`${at}sha:${head}...sha:new`, commits)
    fakes.forge.commits.set(
      `${at}main...sha:new`,
      commits && commits.filter((row) => !based.includes(row.sha)),
    )
  }

  async function held(
    data: Partial<Parameters<typeof makeFixRun>[1]> = {},
    extra: Partial<MergeInput> = {},
  ) {
    const { repo } = await setUp({ head, checks: [ciCheck("passed")] })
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
      state: "paused",
      abandonReason: "needs_person",
      strategy: "pr",
      prNumber: 1,
      branch: head,
      sessionId: "cse_7",
      ...data,
    })
    await test.db.githubApp.deleteMany()
    await makeGithubApp(test.db)
    const result = await press(repo, {
      head: `sha:${head}`,
      fix: true,
      ...extra,
    })
    const set = (change: Parameters<typeof test.db.fixRun.update>[0]["data"]) =>
      test.db.fixRun.update({ where: { id: fix.id }, data: change })
    return { repo, fix, result, set }
  }

  it("is refused where the fix run merges it itself", async () => {
    const { result } = await held({
      state: "waiting_ci",
      strategy: "merge_dev",
      targetBranch: "main",
    })
    expect(!result.ok && result.message).toContain("merges it by itself")
    expect(await test.db.pullRun.count()).toBe(0)
  })

  it("is kept, and carried out with what the fix run pushed", async () => {
    const { repo, result, set } = await held()
    expect(result).toMatchObject({ ok: true, state: "checking" })
    // However long that takes, whatever it pushes, and never beside it.
    fakes.forge.heads.set(`${repo.fullName}:${head}`, "sha:new")
    fakes.forge.checks.set("sha:new", [ciCheck("failed")])
    await bench.pass(90)
    expect((await bench.run(repo.id)).state).toBe("checking")
    expect(bench.sessions()).toEqual([])

    await set({ state: "pr_open", headSha: "sha:new" })
    pushedSince(repo, [byKaido, bySession("session_7")])
    fakes.forge.checks.set("sha:new", [ciCheck("passed")])
    await bench.pass()
    await bench.pass(3)
    expect((await bench.run(repo.id)).state).toBe("merged")
    expect(merges()).toMatchObject([{ args: [1, "sha:new", {}] }])
  })

  it("takes a new press where the fix run changed a workflow since", async () => {
    const { repo, set } = await held()
    const file = ".github/workflows/ci.yml"
    fakes.forge.heads.set(`${repo.fullName}:${head}`, "sha:new")
    fakes.forge.checks.set("sha:new", [ciCheck("passed")])
    for (const from of [head, "main"]) {
      fakes.forge.diffs.set(`${repo.fullName}:${from}...new`, {
        files: ["src/index.ts", file],
        additions: 1,
        deletions: 1,
      })
    }
    pushedSince(repo, [bySession("session_7")])
    await set({ state: "pr_open", headSha: "sha:new" })
    await bench.pass()
    await bench.pass(3)
    expect(await bench.run(repo.id)).toMatchObject({
      state: "passed",
      protectedFiles: [file],
      outcome: expect.stringContaining("press Merge"),
    })
    expect(merges()).toEqual([])
  })

  it.each<[string, ForgeCommit[] | null, string]>([
    [
      "a colleague's, under the session's own",
      [{ ...byKaido, author: "kim", committer: "kim" }, bySession("session_7")],
      "Somebody else pushed",
    ],
    [
      "one that only claims to be the session's",
      [{ ...bySession("session_7"), verified: false }],
      "Somebody else pushed",
    ],
    [
      "one signed by somebody else in Kaido's name",
      [{ ...byKaido, committer: "kim" }],
      "Somebody else pushed",
    ],
    ["another session's", [bySession("session_8")], "Somebody else pushed"],
    [
      "one that names no session",
      [{ ...bySession("session_7"), message: "Fix it" }],
      "Somebody else pushed",
    ],
    ["not readable", null, "could not be read"],
    ["none at all", [], "Somebody else pushed"],
  ])("does not merge with commits that are %s", async (_, commits, why) => {
    const { repo, set } = await held()
    fakes.forge.heads.set(`${repo.fullName}:${head}`, "sha:new")
    fakes.forge.checks.set("sha:new", [ciCheck("passed")])
    pushedSince(repo, commits)
    // The fix machine takes whatever is on the branch for the run's.
    await set({ state: "pr_open", headSha: "sha:new" })
    await bench.pass()
    await bench.pass(3)
    const run = await bench.run(repo.id)
    expect(run.state).toBe("stopped")
    expect(run.outcome).toContain(why)
    expect(merges()).toEqual([])
  })

  it("takes what a merge of the base branch brought in", async () => {
    const { repo, set } = await held()
    const theirs = { ...byKaido, sha: "m", author: "kim", committer: "kim" }
    fakes.forge.heads.set(`${repo.fullName}:${head}`, "sha:new")
    fakes.forge.checks.set("sha:new", [ciCheck("passed")])
    pushedSince(repo, [theirs, bySession("session_7")], ["m"])
    await set({ state: "pr_open", headSha: "sha:new" })
    await bench.pass()
    await bench.pass(3)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("goes to the fixer where that is red", async () => {
    const { set } = await held()
    await bench.pass()
    await set({ state: "pr_open" })
    fakes.forge.checks.set(`sha:${head}`, [ciCheck("failed")])
    await bench.pass()
    await bench.pass(3)
    await bench.pass()
    expect(bench.sessions()).toHaveLength(1)
  })

  it.each([
    [
      "left it to a person",
      { state: "pr_for_human", outcome: "It changes protected files: a.yml" },
      "protected files: a.yml",
    ],
    [
      "failed with new commits",
      { state: "failed", headSha: "sha:new" },
      "before its change was checked",
    ],
    [
      "somebody else pushed",
      { state: "pr_open", headSha: "sha:other" },
      "Somebody else pushed",
    ],
  ] as const)("says why where it %s", async (_, change, why) => {
    const { repo, set } = await held()
    fakes.forge.heads.set(`${repo.fullName}:${head}`, "sha:new")
    await bench.pass()
    await set(change)
    await bench.pass()
    const run = await bench.run(repo.id)
    expect(run.state).toBe("stopped")
    expect(run.outcome).toContain(why)
    expect(merges()).toEqual([])
  })

  it("can be cancelled meanwhile", async () => {
    const { repo, result, set } = await held()
    if (!result.ok) throw new Error(result.message)
    await cancelMerge(test.db, {
      orgId: repo.orgId,
      runId: result.runId,
      by: "Kim",
      mcp: false,
      now: bench.now(),
    })
    await set({ state: "pr_open" })
    await bench.pass()
    await bench.pass(3)
    expect(merges()).toEqual([])
  })
})

describe("a forge that does not answer now and then", () => {
  const silent = () => {
    const get = fakes.forge.getPullRequest
    fakes.forge.getPullRequest = async () =>
      fail("UNAVAILABLE", "The forge did not answer.")
    return () => {
      fakes.forge.getPullRequest = get
    }
  }
  async function hiccup(minutes = 1) {
    const back = silent()
    await bench.pass(minutes)
    back()
    await bench.pass(minutes)
  }

  it("does not end a merge that waits, unless it stays silent", async () => {
    const { repo } = await setUp({ checks: [ciCheck("failed")] })
    await press(repo, { fix: true })
    await bench.pass()
    await finishes(repo, {
      said: "KAIDO-ABANDON: needs_person\nSet the token.",
    })
    await hiccup(11)
    await bench.pass(70)
    await hiccup(11)
    expect((await bench.run(repo.id)).state).toBe("checking")
    silent()
    for (let look = 0; look < 8; look++) await bench.pass(11)
    expect((await bench.run(repo.id)).state).toBe("failed")
  })

  it.each([
    ["the fixer is signed out", () => (fakes.fixer.signedIn = false)],
    ["fixes are paused", () => setPause(test.db, true, "Kim", bench.now())],
  ])("does not end one in the queue while %s", async (_, stop) => {
    const { repo } = await setUp()
    await stop()
    await press(repo, { fix: true })
    await bench.pass()
    await hiccup()
    await bench.pass(70)
    await hiccup()
    expect((await bench.run(repo.id)).state).toBe("queued")
    silent()
    for (let look = 0; look < 8; look++) await bench.pass(11)
    expect((await bench.run(repo.id)).state).toBe("failed")
  })
})

describe("a session that its provider does not start", () => {
  it("waits for another one that is out of usage", async () => {
    const second = fakeFixer()
    overrides.fixers = { second }
    const plan = (usedPercent: number) => ({
      extra: false,
      windows: [{ usedPercent, resetsAt: null, shared: true }],
    })
    fakes.fixer.plan = plan(10)
    fakes.fixer.broken = "It has no environment for that."
    second.plan = plan(100)
    // What other tests left of a pause.
    await test.db.fixerConnection.deleteMany()
    await test.db.fixerConnection.create({
      data: { id: "second", position: 1 },
    })
    try {
      const { repo } = await setUp()
      await press(repo, { fix: true })
      for (let turn = 0; turn < 4; turn++) await bench.pass()
      const waits = await bench.run(repo.id)
      expect(waits).toMatchObject({
        state: "queued",
        failedFixers: ["install"],
      })
      expect(failuresOf(waits).map(({ kind }) => kind)).not.toContain("session")

      second.plan = plan(5)
      await bench.pass(31)
      expect(await bench.run(repo.id)).toMatchObject({
        state: "running",
        fixerId: "second",
      })
    } finally {
      await test.db.fixerConnection.deleteMany()
    }
  })
})
