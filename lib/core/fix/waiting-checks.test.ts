import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { ForgeCheckRun } from "@/lib/core/contracts/forge"
import { startPullCare } from "@/lib/core/pulls/care"
import { listOpenPulls } from "@/lib/core/pulls/list"
import type { FixStrategy } from "@/lib/generated/prisma/enums"
import { CHECKS, OUTSIDE } from "@/lib/strings/fix"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApp, makeIssue, makeRepo, makeReport } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { queueFixRun } from "./queue"
import { timelineOf } from "./store"
import { tick } from "./tick"

/** Checks that fail once the pull request waits for a person. */

const WORKFLOW = ".github/workflows/ci.yml"
const PROTECTED = `It changes protected files: ${WORKFLOW}`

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
  await test.db.organization.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})

async function pass(minutes = 1) {
  now = new Date(now.getTime() + minutes * 60_000)
  await tick(test.db, now)
}
const check = (
  state: ForgeCheckRun["state"],
  name = "test",
): ForgeCheckRun => ({
  name,
  state,
  url: `https://ci.example/${name}`,
})

/** A fix that a person has while its checks still run: it changes a workflow. */
async function handedOver(
  strategy: FixStrategy = "merge_dev",
  files = ["src/a.ts", WORKFLOW],
) {
  const app = await makeApp(test.db)
  const repo = await makeRepo(test.db, {
    appId: app.id,
    strategy,
    targetBranch: "dev",
    protectedPaths: [".github/**"],
  })
  const issue = await makeIssue(test.db, {
    appId: app.id,
    status: "fix_running",
  })
  await makeReport(test.db, { issueId: issue.id })
  const made = await queueFixRun(test.db, {
    issueId: issue.id,
    repoId: repo.id,
  })
  if (!made.ok) throw new Error(made.message)
  const { id } = made.fixRun
  const read = () => test.db.fixRun.findUniqueOrThrow({ where: { id } })
  const branch = "claude/task-one"
  const key = `${repo.fullName}:${branch}`
  const changes = (...files: string[]) =>
    fakes.forge.diffs.set(key, { files, additions: 1, deletions: 1 })
  const at = {
    repo,
    issue,
    read,
    changes,
    set: async (...runs: ForgeCheckRun[]) =>
      fakes.forge.checks.set((await read()).headSha!, runs),
    /** Its session ends its turn, with another commit where one is named. */
    ends: async (text: string, sha?: string) => {
      if (sha) fakes.forge.heads.set(key, sha)
      fakes.fixer.set((await read()).sessionId!, {
        state: "turn_ended",
        branch,
        lastMessage: { text, at: new Date(now.getTime() + 1000).toISOString() },
      })
      for (let i = 0; i < 3; i++) await pass()
    },
    messages: async () =>
      fakes.fixer.sessions.get((await read()).sessionId!)?.messages ?? [],
    sentBack: async () =>
      timelineOf(await read()).filter(({ event }) => event === CHECKS.sentBack),
    /** What the list says of it, read with these checks. */
    row: async (checks: "failed" | "passed") => {
      const { prNumber, headSha } = await read()
      const pull = {
        number: prNumber,
        title: "Fix",
        author: "kaido-test",
        isBot: true,
        draft: false,
        base: "main",
        head: branch,
        ownBranch: true,
        headSha,
        headByPerson: false,
        labels: ["needs-human"],
        checks,
        conflicts: false,
        createdAt: now,
      }
      const items = JSON.parse(JSON.stringify([pull]))
      await test.db.pullRequestSnapshot.upsert({
        where: { repoId: repo.id },
        create: { repoId: repo.id, items, readAt: now, triedAt: now },
        update: { items },
      })
      return (await listOpenPulls(test.db, app.orgId, {}, now)).all[0]!
    },
  }
  await pass()
  fakes.forge.branches.add(key)
  changes(...files)
  await at.ends("KAIDO-NOTE\nProtected: ci.yml, to run the tests.", "first")
  expect(await read()).toMatchObject(
    files.includes(WORKFLOW)
      ? {
          state: "pr_for_human",
          outcome: PROTECTED,
          protectedFiles: [WORKFLOW],
          headSha: "first",
        }
      : { state: "pr_open", headSha: "first" },
  )
  return at
}
type At = Awaited<ReturnType<typeof handedOver>>

/** They failed, and its session has them. */
async function failedOnce(at: At) {
  await at.set(check("failed"), check("pending", "lint"))
  await pass(11)
  await pass()
  await pass()
  expect((await at.read()).state).toBe("session_running")
}
const merged = () => fakes.forge.pullRequests.some((pull) => pull.merged)

describe.each(["merge_dev", "pr"] as const)("with %s", (strategy) => {
  it("sends them to its own session, and then asks for the same approval", async () => {
    const at = await handedOver(strategy)
    const { sessionId, prNumber } = await at.read()
    await at.set(check("failed"))
    // Nobody is asked for what happens anyway.
    const row = await at.row("failed")
    expect(row).toMatchObject({
      needsYou: false,
      needsPerson: false,
      ask: null,
    })
    expect(row.state).toMatchObject({ state: "fixing", next: "fixer" })

    await failedOnce(at)
    expect((await at.messages())[0]).toContain(CHECKS.thenPerson)
    expect((await at.messages())[0]).not.toContain(CHECKS.thenKaido)

    await at.ends("KAIDO-NOTE\nProtected: ci.yml, to run the tests.", "second")
    await at.set(check("passed"))
    await pass(11)
    await pass(11)
    expect(await at.read()).toMatchObject({
      state: "pr_for_human",
      outcome: PROTECTED,
      protectedFiles: [WORKFLOW],
      protectedWhy: "ci.yml, to run the tests.",
      headSha: "second",
      sessionId,
      prNumber,
    })
    expect(await at.sentBack()).toHaveLength(1)
    expect(fakes.fixer.sessions.size).toBe(1)
    expect(merged()).toBe(false)
    const after = await at.row("passed")
    expect(after.needsYou).toBe(true)
    expect(after.protectedChange).toContain("ci.yml (protected)")
  })

  it("waits for a failure by chance to pass, without a commit", async () => {
    const at = await handedOver(strategy)
    await failedOnce(at)
    await at.ends("KAIDO-WAIT: checks\nA download timed out.")
    expect(await at.read()).toMatchObject({
      state: "waiting_outside",
      outsideNote: "A download timed out.",
    })
    await at.set(check("passed"))
    await pass(4)
    await pass()
    await pass(11)
    expect(await at.read()).toMatchObject({
      state: "pr_for_human",
      outcome: PROTECTED,
      protectedFiles: [WORKFLOW],
      headSha: "first",
    })
    expect(timelineOf(await at.read()).map(({ event }) => event)).toContain(
      OUTSIDE.passed,
    )
    expect(merged()).toBe(false)
  })

  it("asks a person once the same failure comes twice", async () => {
    const at = await handedOver(strategy)
    await failedOnce(at)
    await at.ends("KAIDO-NOTE\nWhat: tried.", "second")
    await at.set(check("failed"))
    for (let i = 0; i < 4; i++) await pass(11)
    expect(await at.read()).toMatchObject({
      state: "pr_for_human",
      ciState: "failed",
      outcome: `${PROTECTED}. ${CHECKS.outcome.same}`,
      protectedFiles: [WORKFLOW],
    })
    expect(await at.sentBack()).toHaveLength(1)
    expect((await at.row("failed")).needsYou).toBe(true)
  })

  it("asks a person where its session changed nothing", async () => {
    const at = await handedOver(strategy)
    await failedOnce(at)
    await at.ends("I found nothing to change.")
    for (let i = 0; i < 3; i++) await pass(11)
    expect(await at.read()).toMatchObject({
      state: "pr_for_human",
      outcome: `${PROTECTED}. ${CHECKS.outcome.nothing}`,
      protectedFiles: [WORKFLOW],
    })
    expect(await at.sentBack()).toHaveLength(1)
  })
})

describe("that only waits for its merge", () => {
  const opened = () => handedOver("pr", ["src/a.ts"])

  it("goes back to its own session, and then asks for the merge", async () => {
    const at = await opened()
    await at.set(check("failed"))
    const row = await at.row("failed")
    expect(row).toMatchObject({ needsYou: false, ask: null })
    expect(row.state).toMatchObject({ state: "fixing", next: "fixer" })

    await failedOnce(at)
    expect((await at.messages())[0]).toContain(CHECKS.thenPerson)
    await at.ends("KAIDO-NOTE\nWhat: repaired.", "second")
    await at.set(check("passed"))
    await pass(11)
    await pass(11)
    expect(await at.read()).toMatchObject({
      state: "pr_open",
      headSha: "second",
    })
    expect(await at.sentBack()).toHaveLength(1)
    expect(fakes.fixer.sessions.size).toBe(1)
    expect(merged()).toBe(false)
    expect((await at.row("passed")).needsYou).toBe(true)
  })

  it.each([
    ["the same failure comes twice", "second", CHECKS.outcome.same],
    ["its session changed nothing", undefined, CHECKS.outcome.nothing],
  ])("asks a person once %s", async (_, sha, outcome) => {
    const at = await opened()
    await failedOnce(at)
    await at.ends("KAIDO-NOTE\nWhat: tried.", sha)
    await at.set(check("failed"))
    for (let i = 0; i < 4; i++) await pass(11)
    expect(await at.read()).toMatchObject({
      state: "pr_for_human",
      ciState: "failed",
      outcome,
    })
    expect(await at.sentBack()).toHaveLength(1)
    expect(fakes.forge.pullRequests).toHaveLength(1)
    const row = await at.row("failed")
    expect(row).toMatchObject({ needsYou: true })
    expect(row.whyYou?.text).toBe(outcome)
  })

  it("stays as it is where somebody pushed to it", async () => {
    const at = await opened()
    const key = `${at.repo.fullName}:claude/task-one`
    fakes.forge.heads.set(key, "theirs")
    fakes.forge.checks.set("theirs", [check("failed")])
    await pass(11)
    await pass(11)
    expect((await at.read()).state).toBe("pr_open")
    expect(await at.sentBack()).toHaveLength(0)
  })
})

it("goes back too where a person has it for a step or a refused merge", async () => {
  const at = await handedOver()
  // Green by the required ones: another check failed.
  await test.db.fixRun.updateMany({
    data: { protectedFiles: [], ciState: "passed", outcome: "It was refused." },
  })
  at.changes("src/a.ts")
  await failedOnce(at)
  await at.ends("KAIDO-NOTE\nWhat: repaired.", "second")
  await at.set(check("passed"))
  await pass(11)
  expect(await at.read()).toMatchObject({ state: "pr_open", strategy: "pr" })
  expect(merged()).toBe(false)
})

it("is a person's to merge also when the protected change is gone", async () => {
  const at = await handedOver()
  await failedOnce(at)
  at.changes("src/a.ts")
  await at.ends("KAIDO-NOTE\nWhat: done without it.", "second")
  await at.set(check("passed"))
  await pass(11)
  await pass(11)
  expect(await at.read()).toMatchObject({ state: "pr_open", strategy: "pr" })
  expect(merged()).toBe(false)
})

it("is not taken up by a second session at the scheduled look", async () => {
  const at = await handedOver()
  await at.set(check("failed"))
  await test.db.organization.updateMany({ data: { pullCare: true } })
  const { prNumber } = await at.read()
  const list = fakes.forge.listOpenPullRequests.bind(fakes.forge)
  fakes.forge.listOpenPullRequests = async (repo) => {
    const listed = await list(repo)
    if (!listed.ok) return listed
    return {
      ...listed,
      pullRequests: [
        {
          number: prNumber!,
          title: "Fix",
          author: "kaido-test",
          isBot: true,
          draft: false,
          base: "main",
          head: "claude/task-one",
          ownBranch: true,
          headSha: "first",
          headByPerson: false,
          labels: [],
          checks: "failed" as const,
          conflicts: false,
          createdAt: now,
        } as (typeof listed.pullRequests)[number],
      ],
    }
  }
  const input = { orgId: at.repo.orgId, trigger: "schedule" as const, now }
  const started = async () => {
    const cared = await startPullCare(test.db, input)
    return cared.ok && cared.started
  }
  expect(await started()).toBe(0)
  // Once its own session gave up, the rule may.
  await test.db.fixRun.updateMany({ data: { ciState: "failed" } })
  expect(await started()).toBe(1)
})

it.each<[string, (at: At) => unknown]>([
  [
    "somebody pushed to it",
    (at) => {
      const key = `${at.repo.fullName}:claude/task-one`
      fakes.forge.heads.set(key, "theirs")
      fakes.forge.checks.set("theirs", [check("failed")])
    },
  ],
  [
    "the issue is on hold",
    (at) =>
      test.db.issue.update({
        where: { id: at.issue.id },
        data: { heldAt: now },
      }),
  ],
  [
    "the issue was closed",
    (at) =>
      test.db.issue.update({
        where: { id: at.issue.id },
        data: { status: "closed" },
      }),
  ],
  [
    "fixing is off",
    (at) =>
      test.db.repo.update({
        where: { id: at.repo.id },
        data: { fixingEnabled: false },
      }),
  ],
])("stays with the person where %s", async (_, change) => {
  const at = await handedOver()
  await at.set(check("failed"))
  await change(at)
  await pass(11)
  await pass(11)
  expect((await at.read()).state).toBe("pr_for_human")
  expect(await at.sentBack()).toHaveLength(0)
})
