import { fail } from "@kaperkunde/next-kit"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { ForgeCheckRun } from "@/lib/core/contracts/forge"
import { reopenIssue } from "@/lib/core/issues/manage"
import { applyDecision, approveReview } from "@/lib/core/review/execute"
import type { Prisma } from "@/lib/generated/prisma/client"
import { CHECKS, MACHINE } from "@/lib/strings/fix"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeIssue,
  makeRepo,
  makeReport,
} from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { oneMachine } from "@/test/pulls"

import { addFixerComment } from "./comments"
import { allQueued, checkTime } from "./free-machine"
import { queueFixRun } from "./queue"
import { runInclude, runSummary } from "./read"
import { timelineOf } from "./store"
import { tick } from "./tick"

/** Checks that are queued because no machine is free to run them. */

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
  await test.db.pullRun.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})

async function pass(minutes = 1) {
  now = new Date(now.getTime() + minutes * 60_000)
  await tick(test.db, now)
}
const hours = async (count: number) => {
  for (let hour = 0; hour < count; hour++) await pass(60)
}

const check = (
  state: ForgeCheckRun["state"],
  name = "test",
): ForgeCheckRun => ({ name, state, url: `https://ci.example/${name}` })
const queued = (name = "test") => ({ ...check("pending", name), queued: true })

const read = (id: string) => test.db.fixRun.findUniqueOrThrow({ where: { id } })
const eventsOf = async (id: string) =>
  timelineOf(await read(id)).map(({ event }) => event)

async function fix(appId: string, repoId: string) {
  const issue = await makeIssue(test.db, { appId, status: "fix_running" })
  await makeReport(test.db, { issueId: issue.id })
  const made = await queueFixRun(test.db, { issueId: issue.id, repoId })
  if (!made.ok) throw new Error(made.message)
  return made.fixRun.id
}

/** A fix whose pull request into dev has these checks. */
async function toChecks(
  checks: ForgeCheckRun[],
  settings: Partial<Prisma.RepoUncheckedCreateInput> = {},
) {
  const app = await makeApp(test.db)
  const repo = await makeRepo(test.db, {
    appId: app.id,
    strategy: "merge_dev",
    targetBranch: "dev",
    ...settings,
  })
  const id = await fix(app.id, repo.id)
  await pass()
  const branch = `claude/task-${repo.id.slice(-6)}`
  fakes.forge.branches.add(`${repo.fullName}:${branch}`)
  fakes.forge.checks.set(branch, checks)
  fakes.fixer.set((await read(id)).sessionId!, { state: "turn_ended", branch })
  await pass()
  await pass()
  await pass()
  expect((await read(id)).state).toBe("waiting_ci")
  return {
    id,
    app,
    repo,
    branch,
    set: (...runs: ForgeCheckRun[]) => fakes.forge.checks.set(branch, runs),
    into: (base: string) =>
      fakes.forge.pullRequests.find(
        (pull) => pull.repo === repo.fullName && pull.base === base,
      ),
  }
}

describe("a fix whose checks are queued", () => {
  it("merges after 5 hours in the queue, and says what it waits for", async () => {
    const at = await toChecks([check("passed", "lint"), queued()])
    await hours(5)
    const row = await test.db.fixRun.findUniqueOrThrow({
      where: { id: at.id },
      include: runInclude,
    })
    expect(row.state).toBe("waiting_ci")
    expect(runSummary(row).waitsForMachine).not.toBeNull()
    at.set(check("passed", "lint"), check("passed"))
    await pass(3)
    expect((await read(at.id)).state).toBe("merged")
    // Said once each, however often it was looked at.
    const events = await eventsOf(at.id)
    expect(events.filter((event) => event === MACHINE.waits)).toHaveLength(1)
    expect(events.filter((event) => event === MACHINE.over)).toHaveLength(1)
  })

  it("has an hour from when a machine took them", async () => {
    const at = await toChecks([queued()])
    await hours(5)
    at.set(check("pending"), queued("later"))
    await pass(3)
    await pass(55)
    expect((await read(at.id)).state).toBe("waiting_ci")
    await pass(6)
    expect(await read(at.id)).toMatchObject({
      state: "pr_for_human",
      outcome: CHECKS.timedOut,
    })
  })

  it("goes to a person after 3 days", async () => {
    const at = await toChecks([queued()])
    await pass(3 * 24 * 60 - 10)
    expect((await read(at.id)).state).toBe("waiting_ci")
    await pass(10)
    expect(await read(at.id)).toMatchObject({
      state: "pr_for_human",
      outcome: CHECKS.noMachine,
    })
  })

  it("is not given up when the forge fails to answer once", async () => {
    const at = await toChecks([queued()])
    await hours(5)
    const { getChecks, getPullRequest } = fakes.forge
    for (const method of ["getChecks", "getPullRequest"] as const) {
      fakes.forge[method] = async () => fail("UNAVAILABLE", "Not now.")
      await pass(3)
      Object.assign(fakes.forge, { getChecks, getPullRequest })
      expect((await read(at.id)).state).toBe("waiting_ci")
      await pass(3)
      expect((await read(at.id)).ciState).toBe("waiting for a machine")
    }
    // One that stays silent still ends it.
    fakes.forge.getPullRequest = async () => fail("UNAVAILABLE", "Not now.")
    await pass(3)
    await pass(121)
    expect((await read(at.id)).state).toBe("failed")
  })

  it("lets the next fix in its repository start", async () => {
    const at = await toChecks([check("pending")], { parallelFixes: 1 })
    const next = await fix(at.app.id, at.repo.id)
    await pass()
    expect((await read(next)).state).toBe("queued")
    at.set(queued())
    await pass()
    await pass()
    expect((await read(next)).state).toBe("session_running")
    expect((await read(at.id)).state).toBe("waiting_ci")
  })

  it("keeps the next ones back once too many are queued", async () => {
    const at = await toChecks([queued()], { parallelFixes: 2 })
    const ids = [at.id]
    for (let i = 0; i < 6; i++) ids.push(await fix(at.app.id, at.repo.id))
    for (let i = 0; i < 20; i++) {
      await pass(3)
      for (const [n, id] of ids.entries()) {
        const run = await read(id)
        if (run.state !== "session_running") continue
        const branch = `${at.branch}-${n}`
        fakes.forge.branches.add(`${at.repo.fullName}:${branch}`)
        fakes.forge.checks.set(branch, [queued()])
        fakes.fixer.set(run.sessionId!, { state: "turn_ended", branch })
      }
    }
    const states = await Promise.all(
      ids.map(async (id) => (await read(id)).state),
    )
    expect(states.filter((state) => state === "waiting_ci")).toHaveLength(4)
    expect(states.filter((state) => state === "queued")).toHaveLength(3)
    // Once a machine is free they go on.
    at.set(check("passed"))
    await pass(3)
    await pass(3)
    expect((await read(at.id)).state).toBe("merged")
    expect((await read(ids[4]!)).state).toBe("session_running")
  })

  it("goes on with a comment, and then checks again", async () => {
    const at = await toChecks([queued()])
    const run = await read(at.id)
    await addFixerComment(test.db, {
      issueId: run.issueId,
      body: "Also cover the empty list.",
      by: { userId: (await makeAdmin(test.db)).id, name: "Kim" },
      now,
    })
    await pass()
    expect((await read(at.id)).state).toBe("session_running")
    expect(fakes.fixer.sessions.get(run.sessionId!)?.messages).toHaveLength(1)
  })

  it("waits for the job that a missing required check needs", async () => {
    expect(allQueued([queued("other")], ["test"])).toBe(true)
    expect(allQueued([queued("a"), check("pending", "b")], ["test"])).toBe(
      false,
    )
    expect(allQueued([queued(), check("pending", "other")], ["test"])).toBe(
      true,
    )
    expect(allQueued([check("passed")], [])).toBe(false)
    const at = await toChecks([queued("build")], { requiredChecks: ["test"] })
    await hours(5)
    expect((await read(at.id)).ciState).toBe("waiting for a machine")
    at.set({ ...check("pending", "build"), startedAt: now })
    await pass(3)
    await pass(50)
    expect((await read(at.id)).state).toBe("waiting_ci")
    at.set(check("passed", "build"), check("passed"))
    await pass()
    expect((await read(at.id)).state).toBe("merged")
  })

  it("waits for it also while another job takes too long", async () => {
    const stuck = { ...check("pending", "stuck"), startedAt: now }
    const at = await toChecks([queued("build"), stuck], {
      requiredChecks: ["test"],
    })
    await hours(3)
    expect((await read(at.id)).state).toBe("waiting_ci")
    at.set(check("passed", "build"), check("passed"), stuck)
    await pass()
    expect((await read(at.id)).state).toBe("merged")
  })

  it("does not merge where a required check never shows", async () => {
    const at = await toChecks([queued("other")], { requiredChecks: ["test"] })
    await hours(2)
    at.set(check("passed", "other"))
    await pass(3)
    await pass(65)
    expect(await read(at.id)).toMatchObject({
      state: "pr_for_human",
      outcome: CHECKS.timedOut,
    })

    const never = await toChecks([queued("other")], {
      requiredChecks: ["test"],
    })
    await pass(3 * 24 * 60)
    expect((await read(never.id)).outcome).toBe(CHECKS.noMachine)
  })
})

describe("a fix whose slow checks were skipped", () => {
  const skipped = (name: string) => ({
    ...check("passed", name),
    skipped: true,
  })

  it.each([
    [
      "with its expression",
      "e2e (${{ matrix.shard }})",
      ["e2e (1)", "e2e (2)"],
    ],
    ["in the middle", "e2e ${{ matrix.os }} run", ["e2e linux run"]],
    ["without its values", "e2e", ["e2e (1)"]],
    ["as the one that calls them", "e2e", ["e2e / shard (1)"]],
  ])("does not merge with a job named %s", async (_, name, slowChecks) => {
    const at = await toChecks([check("passed", "lint"), skipped(name)], {
      slowChecks,
    })
    await pass(10)
    expect((await read(at.id)).state).toBe("waiting_ci")
    expect(fakes.forge.pullRequests.some((pull) => pull.merged)).toBe(false)
    // Another run of the workflow did them after all.
    at.set(
      check("passed", "lint"),
      skipped(name),
      ...slowChecks.map((slow) => check("passed", slow)),
    )
    await pass(3)
    expect((await read(at.id)).state).toBe("merged")
  })

  it("merges where another job was skipped", async () => {
    const at = await toChecks(
      [
        check("passed", "lint"),
        skipped("deploy (${{ matrix.to }})"),
        skipped("e2e-report"),
      ],
      { slowChecks: ["e2e (1)"] },
    )
    await pass(10)
    expect((await read(at.id)).state).toBe("merged")
  })
})

describe("a fix whose checks run one after another", () => {
  const jobs = ["one", "two", "three", "four", "five"]
  const work = (from: Date, minutes: number) =>
    oneMachine(jobs, { from, now, minutes })
  /** Looks every 5 minutes, as one machine does the jobs. */
  async function watch(
    at: Awaited<ReturnType<typeof toChecks>>,
    minutes: number,
    passes: number,
  ) {
    const from = now
    for (let i = 0; i < passes; i++) {
      at.set(...work(from, minutes))
      await pass(5)
    }
  }

  it("merges though all of them take longer than one may", async () => {
    const at = await toChecks([check("pending")])
    await watch(at, 25, 28)
    expect((await read(at.id)).state).toBe("merged")
  })

  it("goes to a person when one of them runs too long", async () => {
    const at = await toChecks([check("pending")])
    await watch(at, 90, 12)
    expect((await read(at.id)).state).toBe("waiting_ci")
    await watch(at, 90, 1)
    const from = new Date(now.getTime() - 65 * 60_000)
    at.set(...work(from, 90))
    await pass()
    expect((await read(at.id)).outcome).toBe(CHECKS.timedOut)
  })

  it("has the limit its repository sets", async () => {
    const at = await toChecks([check("pending")], { checkMinutes: 100 })
    await watch(at, 90, 95)
    expect((await read(at.id)).state).toBe("merged")
  })

  it("is not given up when the forge fails late in the work", async () => {
    const at = await toChecks([check("pending")])
    const from = now
    for (let i = 0; i < 36; i++) {
      at.set(...work(from, 50))
      await pass(5)
    }
    const { getChecks, getPullRequest } = fakes.forge
    for (const method of ["getChecks", "getPullRequest"] as const) {
      fakes.forge[method] = async () => fail("UNAVAILABLE", "Not now.")
      await pass()
      Object.assign(fakes.forge, { getChecks, getPullRequest })
      at.set(...work(from, 50))
      await pass()
      expect(await read(at.id)).toMatchObject({
        state: "waiting_ci",
        error: null,
      })
    }
    // One that stays silent still ends it.
    fakes.forge.getPullRequest = async () => fail("UNAVAILABLE", "Not now.")
    await pass()
    await pass(121)
    expect((await read(at.id)).state).toBe("failed")
  })

  it("has 3 days for all of it", async () => {
    const at = await toChecks([check("pending")])
    for (let i = 0; i < 3 * 24 * 2 - 1; i++) {
      at.set({ ...check("pending"), startedAt: now })
      await pass(30)
    }
    expect((await read(at.id)).state).toBe("waiting_ci")
    at.set({ ...check("pending"), startedAt: now })
    await pass(30)
    expect((await read(at.id)).outcome).toBe(CHECKS.timedOut)
  })

  it("counts from what moved last where a check has no start", () => {
    const at = (minutes: number) => new Date(minutes * 60_000)
    const time = { since: at(0), now: at(100), limitMs: 60 * 60_000 }
    const open = check("pending")
    const done = { ...check("passed", "lint"), finishedAt: at(50) }
    expect(checkTime([open], time).late).toEqual([open])
    expect(checkTime([open, done], time)).toEqual({ late: [], movedAt: at(50) })
    const old = { ...open, startedAt: at(30) }
    expect(checkTime([old, done], time).late).toEqual([old])
    expect(checkTime([queued(), done], time).late).toEqual([])
    // A clock that is ahead.
    const ahead = { ...open, startedAt: at(500) }
    expect(checkTime([ahead], time).movedAt).toEqual(at(100))
  })
})

describe("a fix a person got because its checks took too long", () => {
  /** As the version before left it. */
  async function timedOut(
    settings: Partial<Prisma.RepoUncheckedCreateInput> = {},
  ) {
    const at = await toChecks([check("pending")], settings)
    await pass(65)
    expect(await read(at.id)).toMatchObject({
      state: "pr_for_human",
      ciState: "timed out",
    })
    const { issueId } = await read(at.id)
    await test.db.issue.update({
      where: { id: issueId },
      data: { status: "open" },
    })
    return { ...at, issueId }
  }
  const later = async () => {
    await pass(11)
    await pass()
    await pass(3)
  }
  type At = Awaited<ReturnType<typeof timedOut>>
  /** Its commit, or what Kaido made of it, has all that is on dev. */
  const upToDate = (at: At, sha = `sha:${at.branch}`) =>
    fakes.forge.commits.set(`${at.repo.fullName}:${sha}...dev`, [])
  /** More of them, in the same repository. */
  async function more(at: At, count: number) {
    const { id: _, number: __, ...row } = await read(at.id)
    const ids: string[] = []
    for (let i = 1; i <= count; i++) {
      const issue = await makeIssue(test.db, { appId: at.app.id })
      await makeReport(test.db, { issueId: issue.id })
      const branch = `${at.branch}-${i}`
      fakes.forge.branches.add(`${at.repo.fullName}:${branch}`)
      fakes.forge.checks.set(branch, [check("passed")])
      const made = { head: branch, title: "A fix", body: "" }
      const { repo } = at
      await fakes.forge.openPullRequest(repo.fullName, { ...made, base: "dev" })
      const pull = await fakes.forge.openPullRequest(repo.fullName, {
        ...made,
        base: "main",
      })
      if (!pull.ok) throw new Error(pull.message)
      const { id } = await test.db.fixRun.create({
        data: {
          ...row,
          number: 1000 + i,
          issueId: issue.id,
          branch,
          headSha: `sha:${branch}`,
          prNumber: pull.pullRequest.number,
          timeline: row.timeline as Prisma.InputJsonArray,
          ask: undefined,
          reads: row.reads as Prisma.InputJsonValue,
        } as Prisma.FixRunUncheckedCreateInput,
      })
      ids.push(id)
    }
    return ids
  }
  const statesOf = async (ids: string[]) =>
    Promise.all(ids.map(async (id) => (await read(id)).state))

  describe("whose issue was closed and opened again", () => {
    const by = { userId: "user_x", name: "Kim" }
    async function closed() {
      const at = await timedOut()
      await applyDecision(test.db, {
        issueId: at.issueId,
        source: "human",
        by,
        decision: { kind: "close", reason: "wont_fix", reasoning: "" },
      })
      at.set(check("passed"))
      upToDate(at)
      await later()
      expect((await read(at.id)).state).toBe("pr_for_human")
      return at
    }
    async function waitsForMerge(at: At) {
      await later()
      await later()
      expect(await read(at.id)).toMatchObject({
        state: "pr_for_human",
        strategy: "pr",
        outcome: CHECKS.reopened,
      })
      expect(at.into("dev")?.state).toBe("open")
    }

    it("is not merged for a report alike", async () => {
      const at = await closed()
      const old = await test.db.issue.findUniqueOrThrow({
        where: { id: at.issueId },
      })
      const issue = await makeIssue(test.db, { appId: at.app.id })
      await makeReport(test.db, { issueId: issue.id })
      const done = await applyDecision(test.db, {
        issueId: issue.id,
        source: "ai",
        decision: {
          kind: "duplicate",
          duplicateOf: old.number,
          reopen: true,
          reasoning: "The same.",
        },
      })
      expect(done.ok).toBe(true)
      const statusOf = async (id: string) =>
        (await test.db.issue.findUniqueOrThrow({ where: { id } })).status
      await later()
      expect((await read(at.id)).state).toBe("pr_for_human")
      expect(await statusOf(issue.id)).toBe("waiting_review")
      expect(await statusOf(old.id)).toBe("closed")
      // That it opens again is no yes to the merge.
      await approveReview(test.db, { issueId: issue.id, by })
      expect(await statusOf(old.id)).toBe("fix_running")
      await waitsForMerge(at)
    })

    it("is not merged where a person opened it", async () => {
      const at = await closed()
      await test.db.issue.update({
        where: { id: at.issueId },
        data: { fixerSince: now },
      })
      await reopenIssue(test.db, { issueId: at.issueId, by, now })
      await waitsForMerge(at)
    })
  })

  it("goes on one at a time for each target branch", async () => {
    const at = await timedOut()
    const ids = [at.id, ...(await more(at, 5))]
    at.set(check("passed"))
    for (let i = 0; i < 40; i++) {
      await pass(3)
      const states = await statesOf(ids)
      const under = states.filter(
        (state) => !["pr_for_human", "merged"].includes(state),
      )
      expect(under.length).toBeLessThanOrEqual(1)
    }
  })

  it.each([
    ["an answer", { blockedOn: "Which one?" }],
    ["a permission", { permission: { wants: "Run it" } }],
  ])("lets the next one go after an hour's wait for %s", async (_, stop) => {
    const at = await timedOut()
    const [next] = await more(at, 1)
    fakes.forge.checks.set(`${at.branch}-1`, [check("pending")])
    // It goes on, fails and its session gets stuck.
    at.set(check("failed"))
    await later()
    const { sessionId } = await read(at.id)
    fakes.fixer.set(sessionId!, { state: "blocked", ...stop })
    for (let i = 0; i < 9; i++) await pass()
    expect((await read(at.id)).state).toBe("blocked")
    const branch = `${at.branch}-1`
    fakes.forge.checks.set(branch, [check("passed")])
    fakes.forge.commits.set(`${at.repo.fullName}:sha:${branch}...dev`, [])
    await later()
    await later()
    expect((await read(next!)).state).toBe("pr_for_human")
    await pass(60)
    await later()
    expect((await read(next!)).state).toBe("merged")
    expect((await read(at.id)).state).toBe("blocked")
  })

  it("goes on also where every place is taken", async () => {
    const at = await timedOut({ parallelFixes: 1 })
    at.set(check("passed"))
    upToDate(at)
    const next = await fix(at.app.id, at.repo.id)
    await pass()
    expect((await read(next)).state).toBe("session_running")
    await later()
    expect((await read(at.id)).state).toBe("merged")
    expect((await read(next)).state).toBe("session_running")
  })

  it("says that it waits for its turn, and no longer once it does not", async () => {
    const at = await timedOut()
    const [next] = await more(at, 1)
    at.set(check("passed"))
    fakes.forge.checks.set(`merged:${at.branch}`, [check("pending")])
    await later()
    expect((await read(at.id)).state).toBe("waiting_ci")
    const row = await test.db.fixRun.findUniqueOrThrow({
      where: { id: next! },
      include: runInclude,
    })
    expect(row).toMatchObject({
      state: "pr_for_human",
      ciState: "waiting for its turn",
      outcome: MACHINE.turn,
    })
    expect(runSummary(row).waitsForTurn).toBe(true)
    await test.db.repo.update({
      where: { id: at.repo.id },
      data: { fixingEnabled: false },
    })
    await later()
    expect(await read(next!)).toMatchObject({
      state: "pr_for_human",
      ciState: "timed out",
      outcome: CHECKS.timedOut,
    })
    // Turned on again, it goes on once the first one is through.
    await test.db.repo.update({
      where: { id: at.repo.id },
      data: { fixingEnabled: true },
    })
    upToDate(at, `merged:${at.branch}`)
    fakes.forge.checks.set(`merged:${at.branch}`, [check("passed")])
    fakes.forge.commits.set(`${at.repo.fullName}:sha:${at.branch}-1...dev`, [])
    await later()
    await later()
    expect((await read(at.id)).state).toBe("merged")
    expect((await read(next!)).state).toBe("merged")
  })

  it("is tested on the newest target branch before it merges", async () => {
    const at = await timedOut()
    at.set(check("passed"))
    const made = `merged:${at.branch}`
    fakes.forge.checks.set(made, [check("pending")])
    await later()
    await pass()
    expect(await read(at.id)).toMatchObject({
      state: "waiting_ci",
      headSha: made,
    })
    expect(at.into("dev")?.merged).toBe(false)
    // It holds what is on dev now, so nobody is to merge it into main.
    expect(
      fakes.forge.calls.filter(({ method }) => method === "closePullRequest"),
    ).toMatchObject([{ args: [at.into("main")!.number] }])
    upToDate(at, made)
    fakes.forge.checks.set(made, [check("passed")])
    await pass(3)
    expect((await read(at.id)).state).toBe("merged")
    expect(await eventsOf(at.id)).toContain(MACHINE.updated)
  })

  it("asks once for the permission to bring in a workflow change", async () => {
    const at = await timedOut()
    const [next] = await more(at, 1)
    at.set(check("passed"))
    fakes.forge.guardsBranches = true
    fakes.forge.workflows = false
    for (let i = 0; i < 4; i++) await later()
    const row = await test.db.fixRun.findUniqueOrThrow({
      where: { id: at.id },
      include: runInclude,
    })
    expect(row.state).toBe("waiting_ci")
    expect(runSummary(row).waitsForPermission).toBe(true)
    expect(await read(next!)).toMatchObject({ ciState: "waiting for its turn" })
    const events = await eventsOf(at.id)
    expect(events.filter((event) => event === MACHINE.permission)).toHaveLength(
      1,
    )

    fakes.forge.workflows = true
    for (const { branch } of [at, { branch: `${at.branch}-1` }]) {
      fakes.forge.checks.set(`merged:${branch}`, [check("passed")])
      upToDate(at, `merged:${branch}`)
    }
    for (let i = 0; i < 3; i++) await later()
    expect(await statesOf([at.id, next!])).toEqual(["merged", "merged"])
  })

  it("goes to a person where the target branch moves each time", async () => {
    const at = await timedOut()
    at.set(check("passed"))
    fakes.forge.checks.set(`merged:${at.branch}`, [check("passed")])
    await later()
    for (let i = 0; i < 12; i++) await pass(3)
    expect(await read(at.id)).toMatchObject({
      state: "pr_for_human",
      outcome: CHECKS.keepsMoving("dev"),
    })
    expect(
      fakes.forge.calls.filter(({ method }) => method === "mergeBranch"),
    ).toHaveLength(3)
    await later()
    expect((await read(at.id)).state).toBe("pr_for_human")
  })

  it("merges where it was to go once they pass", async () => {
    const at = await timedOut()
    await later()
    expect((await read(at.id)).state).toBe("pr_for_human")
    at.set(check("passed"))
    upToDate(at)
    await later()
    expect((await read(at.id)).state).toBe("merged")
    expect(at.into("dev")?.merged).toBe(true)
    expect(at.into("main")?.merged).toBe(false)
  })

  it("goes back to the fixer when they fail", async () => {
    const at = await timedOut()
    at.set(check("failed"))
    await later()
    expect(await eventsOf(at.id)).toContain(CHECKS.sentBack)
    const issue = await test.db.issue.findUniqueOrThrow({
      where: { id: at.issueId },
    })
    expect(issue.status).toBe("fix_running")
  })

  it.each<[string, (at: Awaited<ReturnType<typeof timedOut>>) => unknown]>([
    [
      "its branch has moved",
      (at) => {
        fakes.forge.heads.set(`${at.repo.fullName}:${at.branch}`, "moved")
        fakes.forge.checks.set("moved", [check("passed")])
      },
    ],
    [
      "it changes protected files",
      (at) =>
        test.db.repo.update({
          where: { id: at.repo.id },
          data: { protectedPaths: ["src/**"] },
        }),
    ],
    [
      "a step comes first",
      async (at) => {
        const { prNumber, headSha } = await read(at.id)
        await test.db.pullRun.create({
          data: {
            orgId: at.app.orgId,
            repoId: at.repo.id,
            prNumber: prNumber!,
            title: "A fix",
            headRef: at.branch,
            baseRef: "main",
            startSha: headSha!,
            headSha: headSha!,
            trigger: "schedule",
            state: "stopped",
            holdWhy: "Set the key first.",
          },
        })
      },
    ],
    [
      "its issue was closed",
      (at) =>
        test.db.issue.update({
          where: { id: at.issueId },
          data: { status: "closed" },
        }),
    ],
    [
      "the target's pull request was closed",
      (at) => {
        at.into("dev")!.state = "closed"
      },
    ],
    [
      "fixing was turned off",
      (at) =>
        test.db.repo.update({
          where: { id: at.repo.id },
          data: { fixingEnabled: false },
        }),
    ],
  ])("stays with the person when %s", async (_, change) => {
    const at = await timedOut()
    await change(at)
    at.set(check("passed"))
    await later()
    await later()
    expect((await read(at.id)).state).toBe("pr_for_human")
    expect(fakes.forge.pullRequests.some((pull) => pull.merged)).toBe(false)
  })
})
