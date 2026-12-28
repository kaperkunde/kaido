import { fail } from "@kaperkunde/next-kit"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { ForgeCheckRun } from "@/lib/core/contracts/forge"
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

import { addFixerComment } from "./comments"
import { allQueued } from "./free-machine"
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

  it("does not take a required check that never shows for a queued one", async () => {
    expect(allQueued([queued("other")], ["test"])).toBe(false)
    expect(allQueued([queued(), check("pending", "other")], ["test"])).toBe(
      true,
    )
    expect(allQueued([check("passed")], [])).toBe(false)
    const at = await toChecks([queued("other")], { requiredChecks: ["test"] })
    await pass(65)
    expect((await read(at.id)).outcome).toBe(CHECKS.timedOut)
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

  it("starts only into a free place", async () => {
    const at = await timedOut({ parallelFixes: 1 })
    at.set(check("passed"))
    upToDate(at)
    const next = await fix(at.app.id, at.repo.id)
    await pass()
    expect((await read(next)).state).toBe("session_running")
    await later()
    expect((await read(at.id)).state).toBe("pr_for_human")
    await test.db.fixRun.delete({ where: { id: next } })
    await later()
    expect((await read(at.id)).state).toBe("merged")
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
