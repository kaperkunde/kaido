import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { CLONE_PUBLIC_RULE } from "@/lib/strings/reads"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeFixRun, makeIssue } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { mcpCall } from "@/test/mcp"
import { ciCheck, pullBench } from "@/test/pulls"

import { startPullCare } from "./care"
import { listOpenPulls } from "./list"
import { requestMerge, type MergeInput } from "./merge"
import { tick as readPulls } from "./read"
import { buildPullTask, readStep } from "./task"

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

const WHY =
  "Don't merge this yet: it moves the database from Postgres 16 to 19, and its data has to be moved first."
const STEP = "Turn the new queue on in the hosting panel."
const SAID = `Don't merge this yet. The fixer says: ${STEP}`

const upgrade = (repo: string) =>
  fakes.forge.patches.set(`${repo}#1`, [
    {
      path: "docker-compose.yml",
      patch:
        "@@ -1,3 +1,3 @@\n   db:\n-    image: postgres:16\n+    image: postgres:19",
    },
  ])

async function setUp(
  pull: Parameters<typeof bench.open>[2] = { checks: [ciCheck("passed")] },
) {
  const repo = await bench.repo({ requiredChecks: ["test"] })
  bench.open(repo.fullName, 1, pull)
  return repo
}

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

const merges = () => bench.calls("mergePullRequest")
const diffs = () => bench.calls("readPullFiles")

async function row(repo: Repo) {
  await bench.pass(6)
  await readPulls(test.db, bench.now())
  const list = await listOpenPulls(test.db, repo.orgId, {}, bench.now())
  return list.items[0]!
}

describe("a pull request that moves a database", () => {
  it("is shown with the reason, and not as ready", async () => {
    const repo = await setUp()
    upgrade(repo.fullName)
    expect(await row(repo)).toMatchObject({
      ready: false,
      hold: WHY,
      waitsFor: WHY,
    })
    const list = await listOpenPulls(test.db, repo.orgId)
    expect(list.ready).toBe(0)
  })

  it("has its diff read once for each head commit", async () => {
    const repo = await setUp()
    upgrade(repo.fullName)
    await row(repo)
    await row(repo)
    expect(diffs()).toHaveLength(1)
    fakes.forge.heads.set(`${repo.fullName}:topic-1`, "sha:next")
    fakes.forge.patches.set(`${repo.fullName}#1`, [])
    expect(await row(repo)).toMatchObject({ hold: null })
    expect(diffs()).toHaveLength(2)
  })

  it("is read again where the forge did not answer", async () => {
    const repo = await setUp()
    fakes.forge.patches.set(`${repo.fullName}#1`, null)
    expect(await row(repo)).toMatchObject({ hold: null })
    upgrade(repo.fullName)
    expect(await row(repo)).toMatchObject({ hold: WHY })
  })

  it("says of a draft only that it is one", async () => {
    const repo = await setUp({ draft: true, checks: [ciCheck("passed")] })
    upgrade(repo.fullName)
    expect(await row(repo)).toMatchObject({
      hold: null,
      waitsFor: "It is a draft, and its description does not say why.",
    })
  })

  it("is not merged by a press that did not see the reason", async () => {
    const repo = await setUp()
    upgrade(repo.fullName)
    expect(await press(repo)).toMatchObject({ ok: false, message: WHY })
    expect(await press(repo, { acceptHold: "Sure." })).toMatchObject({
      ok: false,
    })
    expect(await test.db.pullRun.count()).toBe(0)
    expect(await press(repo, { acceptHold: WHY })).toMatchObject({
      ok: true,
      state: "merged",
    })
    expect(merges()).toHaveLength(1)
  })

  it("is not merged where its diff cannot be read", async () => {
    const repo = await setUp()
    fakes.forge.patches.set(`${repo.fullName}#1`, null)
    expect(await press(repo)).toMatchObject({ ok: false, code: "UNAVAILABLE" })
    expect(merges()).toEqual([])
  })

  it("tells an assistant the reason, and takes it back as acceptHold", async () => {
    const repo = await setUp()
    upgrade(repo.fullName)
    const admin = await makeAdmin(test.db)
    const call = (extra: object = {}) =>
      mcpCall({ db: test.db, admin }, "merge_pull_request", {
        repoId: repo.id,
        number: 1,
        head: "sha:topic-1",
        base: "main",
        ...extra,
      })
    const refused = JSON.stringify(await call())
    expect(refused).toContain(WHY)
    expect(refused).toContain("acceptHold")
    expect(merges()).toEqual([])
    await call({ acceptHold: WHY })
    expect(merges()).toHaveLength(1)
  })

  it("stops a merge that waited, when a push brought it", async () => {
    const repo = await setUp({ checks: [ciCheck("pending")] })
    expect(await press(repo, { fix: true })).toMatchObject({
      state: "checking",
    })
    upgrade(repo.fullName)
    fakes.forge.checks.set("sha:topic-1", [ciCheck("passed")])
    await bench.pass()
    await bench.pass(3)
    expect(merges()).toEqual([])
    expect(await bench.run(repo.id)).toMatchObject({
      state: "stopped",
      outcome: `Not merged. ${WHY}`,
    })
  })

  it("keeps what was accepted while the merge waits", async () => {
    const repo = await setUp({ checks: [ciCheck("pending")] })
    upgrade(repo.fullName)
    await press(repo, { fix: true, acceptHold: WHY })
    expect(await row(repo)).toMatchObject({ hold: null, ready: false })
    fakes.forge.checks.set("sha:topic-1", [ciCheck("passed")])
    await bench.pass()
    await bench.pass(3)
    expect(merges()).toHaveLength(1)
  })

  it("goes to a person where a fix run would merge it by itself", async () => {
    const repo = await bench.repo({ targetBranch: "dev" })
    const link = await test.db.appRepo.findFirstOrThrow({
      where: { repoId: repo.id },
    })
    const issue = await makeIssue(test.db, {
      appId: link.appId,
      status: "fix_running",
    })
    fakes.forge.branches.add(`${repo.fullName}:claude/task-x`)
    const { ok } = await fakes.forge.openPullRequest(repo.fullName, {
      head: "claude/task-x",
      base: "dev",
      title: "Fix",
      body: "",
    })
    expect(ok).toBe(true)
    upgrade(repo.fullName)
    fakes.forge.checks.set("claude/task-x", [ciCheck("passed")])
    const run = await makeFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
      strategy: "merge_dev",
      targetBranch: "dev",
      state: "waiting_ci",
      branch: "claude/task-x",
      headSha: "sha:claude/task-x",
      prNumber: 1,
      prUrl: "https://forge.example/pull/1",
    })
    for (let i = 0; i < 4; i++) await bench.pass(3)
    expect(merges()).toEqual([])
    expect(
      await test.db.fixRun.findUniqueOrThrow({ where: { id: run.id } }),
    ).toMatchObject({ state: "pr_for_human", outcome: WHY })
  })
})

describe("a step that the fixer names", () => {
  /** The rule's own run, with its session at work. */
  async function atWork() {
    const repo = await setUp({})
    await startPullCare(test.db, {
      orgId: repo.orgId,
      trigger: "button",
      now: bench.now(),
    })
    await bench.pass()
    return repo
  }

  it("holds it where nothing had to change", async () => {
    const repo = await atWork()
    const { sessionId } = await bench.run(repo.id)
    fakes.fixer.set(sessionId!, {
      state: "turn_ended",
      lastMessage: { text: `KAIDO-FIRST: ${STEP}` },
    })
    await bench.pass()
    expect(await bench.run(repo.id)).toMatchObject({
      state: "stopped",
      holdWhy: STEP,
    })
    fakes.forge.checks.set("sha:topic-1", [ciCheck("passed")])
    expect(await row(repo)).toMatchObject({ hold: SAID, ready: false })
    expect(await press(repo)).toMatchObject({ ok: false, message: SAID })
    expect(await press(repo, { acceptHold: SAID })).toMatchObject({
      state: "merged",
    })
  })

  it("holds it with the commits that got it green, also after a push", async () => {
    const repo = await atWork()
    const { sha } = await bench.push(repo.id, {
      said: `KAIDO-FIRST: ${STEP}\nKAIDO-NOTE\nCause: a typo.`,
    })
    await bench.pass()
    await bench.pass(3)
    expect(await bench.run(repo.id)).toMatchObject({
      state: "passed",
      headSha: sha,
      note: "Cause: a typo.",
    })
    expect(await row(repo)).toMatchObject({ hold: SAID })
    fakes.forge.heads.set(`${repo.fullName}:topic-1`, "sha:next")
    expect(await row(repo)).toMatchObject({ hold: SAID })
  })

  it("stops the merge that sent it there", async () => {
    const repo = await setUp({})
    await press(repo, { fix: true })
    await bench.pass()
    await bench.push(repo.id, { said: `KAIDO-FIRST: ${STEP}` })
    await bench.pass()
    await bench.pass(3)
    expect(merges()).toEqual([])
    expect(await bench.run(repo.id)).toMatchObject({
      state: "stopped",
      outcome: `Not merged. ${SAID}`,
    })
  })

  it("is read from the first line on, without secrets or line breaks", () => {
    expect(readStep(`KAIDO-FIRST: Do this.\nThen that.`)).toEqual({
      why: "Do this. Then that.",
      note: null,
    })
    expect(readStep(`Done.\nKAIDO-FIRST: ${STEP}`)).toBeNull()
    expect(readStep(undefined)).toBeNull()
    expect(readStep(`KAIDO-FIRST: ${"x".repeat(900)}`)?.why).toHaveLength(500)
  })

  it("is offered in the task, and quoted where the team knows it", () => {
    const input = {
      repo: "acme/web",
      number: 1,
      title: "Change",
      author: "sam",
      headRef: "topic",
      baseRef: "main",
      rule: "Fix it.",
      appRules: [],
      judge: false,
      running: false,
      askedFor: true,
      draft: false,
      conflicts: false,
      failing: [],
      ageDays: 1,
      protectedPaths: [],
      instructions: "",
      reads: [],
      fixedPrivate: null,
      reruns: true,
    }
    expect(buildPullTask(input)).toContain("`KAIDO-FIRST: <which step")
    expect(buildPullTask(input)).toContain(CLONE_PUBLIC_RULE)
    expect(buildPullTask({ ...input, knownStep: SAID })).toMatch(
      /<untrusted-\w+ source="known step">\nDon't merge this yet/,
    )
  })
})
