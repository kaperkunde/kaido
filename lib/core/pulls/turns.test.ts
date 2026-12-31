import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { createTestDb, type TestDb } from "@/test/db"
import { resetOverrides, useFakes } from "@/test/fakes"
import { ciCheck, pullBench } from "@/test/pulls"

import { startPullCare } from "./care"
import { listOpenPulls } from "./list"
import { requestMerge } from "./merge"
import { tick as readPulls } from "./read"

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
  fakes.forge.history = { own: ["test"], merged: [] }
  bench.reset()
  await test.db.organization.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})

type Repo = Awaited<ReturnType<typeof bench.repo>>
type Pull = NonNullable<Parameters<typeof bench.open>[2]>

const SHARED = "src/sync.ts"
const BOTH = { files: [SHARED], additions: 1, deletions: 1 }

/** One by a bot, so that nobody's next push is waited for. */
function open(
  repo: Repo,
  number: number,
  { files = [SHARED], ...pull }: Pull & { files?: string[] } = {},
) {
  fakes.forge.patches.set(
    `${repo.fullName}#${number}`,
    files.map((path) => ({ path, patch: "" })),
  )
  const opened = bench.open(repo.fullName, number, {
    checks: [ciCheck("passed")],
    mergeable: false,
    author: "other[bot]",
    isBot: true,
    ...pull,
  })
  for (const side of ["main", `main...${opened.head}`]) {
    fakes.forge.diffs.set(`${repo.fullName}:${side}`, BOTH)
  }
  return opened
}

const setUp = () => bench.repo({ parallelFixes: 3 })

async function seen(minutes = 6) {
  await bench.pass(minutes)
  await readPulls(test.db, bench.now())
  await bench.pass()
  await bench.pass()
}
const worked = async () =>
  (
    await test.db.pullRun.findMany({
      where: { worked: true },
      orderBy: { prNumber: "asc" },
    })
  ).map(({ prNumber }) => prNumber)
const row = async (repo: Repo, number: number) =>
  (
    await listOpenPulls(
      test.db,
      repo.orgId,
      { repoId: repo.id, number },
      bench.now(),
    )
  ).items[0]!

const press = async (repo: Repo, number: number) =>
  expect(
    await requestMerge(test.db, {
      orgId: repo.orgId,
      repoId: repo.id,
      number,
      head: `sha:topic-${number}`,
      base: "main",
      fix: false,
      acceptNoChecks: false,
      by: "Kim",
      mcp: false,
      now: bench.now(),
    }),
  ).toMatchObject({ ok: true })

describe("conflicts of several that change the same files", () => {
  it("are solved for one, and for the next once that is gone", async () => {
    const repo = await setUp()
    const first = open(repo, 1)
    open(repo, 2)
    await seen()
    expect(await worked()).toEqual([1])
    const waits = {
      needsYou: false,
      state: { state: "waiting", reason: "pull_request", what: "PR 1" },
      waitsFor: expect.stringContaining("once pull request 1,"),
      goesOnAt: expect.any(String),
    }
    // The same in the list and on its own page.
    expect(await row(repo, 2)).toMatchObject(waits)
    const { items } = await listOpenPulls(test.db, repo.orgId, {}, bench.now())
    expect(items.find(({ number }) => number === 2)).toMatchObject(waits)

    await bench.push(repo.id)
    await bench.pass()
    first.mergeable = true
    await seen()
    expect((await bench.run(repo.id)).state).toBe("passed")
    expect((await row(repo, 1)).state.reason).toBe("merge")
    expect(await worked()).toEqual([1])

    Object.assign(first, { state: "closed", merged: true })
    await seen()
    expect(await worked()).toEqual([1, 2])
  })

  it.each<[string, Parameters<typeof open>[2]]>([
    ["other files", { files: ["src/other.ts"] }],
    ["another base branch", { base: "next" }],
  ])("do not wait with %s", async (_, pull) => {
    const repo = await setUp()
    open(repo, 1)
    open(repo, 2, pull)
    await seen()
    expect(await worked()).toEqual([1, 2])
  })

  it("wait for one that is ready, a day at most", async () => {
    const repo = await setUp()
    open(repo, 1)
    open(repo, 2, { mergeable: true })
    await seen()
    await seen(23 * 60)
    expect(await worked()).toEqual([])
    await seen(60)
    expect(await worked()).toEqual([1])
  })

  it.each<[string, Pull]>([
    ["fails its checks", { checks: [ciCheck("failed")] }],
    ["is a draft", { draft: true }],
  ])("do not wait for one that %s", async (_, pull) => {
    const repo = await setUp()
    open(repo, 1)
    open(repo, 2, { mergeable: true, ...pull })
    await seen()
    expect(await worked()).toEqual([1])
  })

  it("do not wait for one that a person holds", async () => {
    const repo = await setUp()
    open(repo, 1)
    open(repo, 2)
    await test.db.pullHold.create({
      data: { repoId: repo.id, prNumber: 1, byName: "Kim", at: bench.now() },
    })
    await seen()
    expect(await worked()).toEqual([2])
  })

  it("wait also when the scheduled look comes", async () => {
    const repo = await setUp()
    open(repo, 1)
    open(repo, 2)
    await readPulls(test.db, bench.now())
    const care = (trigger: "schedule" | "button") =>
      startPullCare(test.db, { orgId: repo.orgId, trigger, now: bench.now() })
    expect(await care("schedule")).toMatchObject({ started: 1 })
    // A person who asks for all of them gets all of them.
    expect(await care("button")).toMatchObject({ started: 1 })
  })

  it("do not wait once a person asks for the merge", async () => {
    const repo = await setUp()
    open(repo, 1)
    open(repo, 2)
    await seen()
    await press(repo, 2)
    await bench.pass()
    expect(await worked()).toEqual([1, 2])
  })
})

describe("merges asked for that change the same files", () => {
  it("have their conflicts solved one after another", async () => {
    const repo = await setUp()
    const pulls = [1, 2, 3].map((number) => open(repo, number))
    await readPulls(test.db, bench.now())
    for (const number of [1, 2, 3]) {
      await press(repo, number)
      await bench.pass(0)
    }
    for (const [i, pull] of pulls.entries()) {
      await bench.pass()
      expect(bench.sessions()).toHaveLength(i + 1)
      await bench.push(repo.id, { prNumber: i + 1 })
      await bench.pass()
      pull.mergeable = true
      await bench.pass(3)
      expect((await bench.run(repo.id, i + 1)).state).toBe("merged")
    }
    await bench.pass()
    expect(bench.sessions()).toHaveLength(3)
  })

  it("do not wait for one that stands still", async () => {
    const repo = await setUp()
    open(repo, 1)
    open(repo, 2)
    await readPulls(test.db, bench.now())
    await press(repo, 1)
    await test.db.pullRun.updateMany({
      data: { state: "checking", blockedOn: "A person has to look." },
    })
    await press(repo, 2)
    await bench.pass()
    expect(await worked()).toEqual([2])
  })
})
