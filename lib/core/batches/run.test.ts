import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { ForgeCheckRun } from "@/lib/core/contracts/forge"
import { saveFixSetup } from "@/lib/core/fix/setup"
import { queueFixRun } from "@/lib/core/fix/queue"
import { listOpenPulls } from "@/lib/core/pulls/list"
import { requestMerge } from "@/lib/core/pulls/merge"
import { tick as readPulls } from "@/lib/core/pulls/read"
import type { Prisma, Repo } from "@/lib/generated/prisma/client"
import { BATCH } from "@/lib/strings/batches"
import { CHECKS } from "@/lib/strings/fix"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApp, makeIssue, makeRepo, makeReport } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { ciCheck, oneMachine, pullBench } from "@/test/pulls"

import { stopBatch, takeOut, tryBatching } from "./control"
import { ownListed } from "./line"

/** Merges that are tested together. */

let test: TestDb
let fakes: ReturnType<typeof useFakes>
const bench = pullBench(
  () => test,
  () => fakes,
)
/** What fails wherever this commit is in. */
let bad: Set<string>
/** Every commit whose slow checks ran: what is in it, without itself. */
let tested: Map<string, string[]>
let e2e: (inside: string[], sha: string) => ForgeCheckRun[]

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  fakes = useFakes()
  bench.reset()
  bad = new Set()
  tested = new Map()
  e2e = (inside) => [
    ciCheck(inside.some((sha) => bad.has(sha)) ? "failed" : "passed", "e2e"),
  ]
  fakes.forge.checksOn = (inside, sha) => {
    if (!sha.startsWith("made:")) return undefined
    tested.set(
      sha,
      inside.filter((one) => one.startsWith("sha:topic")),
    )
    return e2e(inside, sha)
  }
  await test.db.fixRun.deleteMany()
  await test.db.pullRun.deleteMany()
  await test.db.repo.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})

const own = [
  ciCheck("passed", "lint"),
  { ...ciCheck("passed", "e2e"), skipped: true },
]
const topics = (...numbers: number[]) => numbers.map((n) => `sha:topic-${n}`)

/** Some pull requests with their merge asked for, each with its own file. */
async function setUp(
  numbers: number[],
  data: Partial<Prisma.RepoUncheckedCreateInput> = {},
) {
  const repo = await bench.repo({
    batching: true,
    slowChecks: ["e2e"],
    batchProven: ["e2e"],
    ...data,
  })
  fakes.forge.branches.add(`${repo.fullName}:main`)
  for (const number of numbers) await open(repo, number)
  return repo
}
async function open(
  repo: Repo,
  number: number,
  files = [`src/${number}.ts`],
  head = `topic-${number}`,
) {
  bench.open(repo.fullName, number, { checks: own, head })
  fakes.forge.patches.set(
    `${repo.fullName}#${number}`,
    files.map((path) => ({ path, patch: null })),
  )
  const asked = await requestMerge(test.db, {
    orgId: repo.orgId,
    repoId: repo.id,
    number,
    head: `sha:${head}`,
    base: "main",
    by: "Kim",
    mcp: false,
    fix: false,
    acceptNoChecks: false,
    now: bench.now(),
  })
  if (!asked.ok) throw new Error(asked.message)
}
const states = async (repo: Repo, ...numbers: number[]) =>
  Promise.all(
    numbers.map(async (number) => (await bench.run(repo.id, number)).state),
  )
const batches = (repo: Repo) =>
  test.db.mergeBatch.findMany({
    where: { repoId: repo.id },
    orderBy: [{ createdAt: "asc" }, { half: "asc" }],
  })
const entries = (repo: Repo) =>
  test.db.mergeEntry.findMany({
    where: { repoId: repo.id },
    orderBy: { prNumber: "asc" },
  })
const mainOf = (repo: Repo) => fakes.forge.heads.get(`${repo.fullName}:main`)
const moveMain = (repo: Repo, sha: string) =>
  fakes.forge.heads.set(`${repo.fullName}:main`, sha)
const leftBranches = () =>
  [...fakes.forge.branches].filter((name) => /kaido-(batch|build)/.test(name))
/** How often the slow checks were set off. */
const started = () =>
  bench
    .calls("createBranch")
    .filter(({ args }) => args[0] === "kaido-batch/main").length
/** What was tested, in this order. */
const runs = () => [...tested.values()]
async function until(done: () => Promise<boolean>, passes = 60) {
  for (let i = 0; i < passes; i++) {
    if (await done()) return
    await bench.pass()
  }
  throw new Error("It never got there.")
}
const over = (repo: Repo, ...numbers: number[]) =>
  until(async () =>
    (await states(repo, ...numbers)).every((state) => state !== "checking"),
  )

describe("slow checks on a pull request itself", () => {
  it("are its batch's to run, so the list and the rule leave them", () => {
    const repo = { batching: true, slowChecks: ["e2e"] }
    const ran = ["lint", "e2e"]
    for (const pull of [
      { checks: "failed" as const, failed: ["e2e"], ran },
      { checks: "cancelled" as const, cancelled: ["e2e"], ran },
      { checks: "running" as const, pending: ["e2e"], ran },
    ]) {
      expect(ownListed(repo, pull)).toMatchObject({
        checks: "passed",
        pending: [],
        failed: [],
        cancelled: [],
      })
      expect(ownListed({ ...repo, batching: false }, pull)).toBe(pull)
    }
    const both = { checks: "failed" as const, failed: ran, ran }
    expect(ownListed(repo, both)).toMatchObject({
      checks: "failed",
      failed: ["lint"],
    })
  })
})

describe("a batch", () => {
  it("starts at once with one alone", async () => {
    const repo = await setUp([1])
    await bench.pass(2)
    expect(await batches(repo)).toMatchObject([
      { state: "testing", members: [{ number: 1, head: "sha:topic-1" }] },
    ])
    expect(await states(repo, 1)).toEqual(["checking"])
    const { sha } = (await batches(repo))[0]!
    await bench.pass(2)
    expect(await states(repo, 1)).toEqual(["merged"])
    // The very commit that was tested, and nothing merged past it.
    expect(mainOf(repo)).toBe(sha)
    expect(bench.calls("mergePullRequest")).toEqual([])
    expect(await entries(repo)).toEqual([])
    expect(leftBranches()).toEqual([])
  })

  it("merges four that pass after one test", async () => {
    const repo = await setUp([1, 2, 3, 4])
    await over(repo, 1, 2, 3, 4)
    expect(await states(repo, 1, 2, 3, 4)).toEqual(Array(4).fill("merged"))
    expect(runs()).toEqual([topics(1, 2, 3, 4)])
    // One push to the branch that sets the tests off.
    const pushes = bench
      .calls("createBranch")
      .filter(({ args }) => args[0] === "kaido-batch/main")
    expect(pushes).toHaveLength(1)
    expect((await bench.run(repo.id, 2)).timeline).toMatchObject(
      expect.arrayContaining([
        expect.objectContaining({ detail: BATCH.landed([1, 2, 3, 4]) }),
      ]),
    )
  })

  describe("on one machine", () => {
    const jobs = ["e2e 1", "e2e 2", "e2e 3", "e2e 4", "e2e 5"]
    const slow = { slowChecks: jobs, batchProven: jobs }
    /** From an hour after they were set off, as others come first. */
    const oneByOne = (minutes: number) => {
      const from = new Map<string, Date>()
      e2e = (_, sha) => {
        if (!from.has(sha)) from.set(sha, new Date(+bench.now() + 60 * 60_000))
        const at = { from: from.get(sha)!, now: bench.now(), minutes }
        return oneMachine(jobs, at)
      }
    }

    it("lands while the machine gets on with its jobs", async () => {
      const repo = await setUp([1, 2], slow)
      oneByOne(25)
      for (let i = 0; i < 40; i++) await bench.pass(5)
      expect(await states(repo, 1, 2)).toEqual(["merged", "merged"])
      expect(await batches(repo)).toHaveLength(1)
    })

    it("gives each job the repository's limit", async () => {
      const long = await setUp([1], { ...slow, checkMinutes: 100 })
      oneByOne(90)
      for (let i = 0; i < 110; i++) await bench.pass(5)
      expect(await states(long, 1)).toEqual(["merged"])

      const repo = await setUp([1], slow)
      for (let i = 0; i < 60; i++) await bench.pass(5)
      expect(await bench.run(repo.id, 1)).toMatchObject({
        state: "stopped",
        outcome: expect.stringContaining(BATCH.timedOut(["e2e 1"], 60)),
      })
    })
  })

  it("takes those that came meanwhile next, up to the largest batch", async () => {
    const repo = await setUp([1], { batchMax: 2 })
    e2e = () => [ciCheck("pending", "e2e")]
    await bench.pass(2)
    for (const number of [2, 3, 4]) await open(repo, number)
    await bench.pass(3)
    expect(await batches(repo)).toHaveLength(1)
    e2e = () => [ciCheck("passed", "e2e")]
    await over(repo, 1, 2, 3, 4)
    expect(runs()).toEqual(
      [topics(1), topics(2, 3), topics(4)].map((part, i) =>
        // What landed before is in it too.
        i === 0 ? part : expect.arrayContaining(part),
      ),
    )
  })

  it.each([
    ["one", [3]],
    ["two", [2, 3]],
  ])("finds %s that fails among four and merges the rest", async (_, wrong) => {
    const repo = await setUp([1, 2, 3, 4], { fixingEnabled: true })
    for (const sha of topics(...wrong)) bad.add(sha)
    const good = [1, 2, 3, 4].filter((n) => !wrong.includes(n))
    await over(repo, 1, 2, 3, 4)
    expect(await states(repo, ...good)).toEqual(good.map(() => "merged"))
    for (const number of wrong) {
      // Back to the fixer, with the check that failed.
      const run = await bench.run(repo.id, number)
      expect(run.state).not.toBe("merged")
      expect(JSON.stringify(run.failures)).toContain("e2e")
    }
    await bench.pass()
    const run = await bench.run(repo.id, wrong[0]!)
    expect(run.taskText).toContain("e2e")
    expect(leftBranches()).toEqual([])
  })

  describe("whose tests GitHub cancelled after a day in the queue", () => {
    const DAY = 24 * 60
    /** What a cancelled job says of its times, from when it was made. */
    function cancelled(minutes: number, from = 0): typeof e2e {
      const made = new Map<string, Date>()
      return (_, sha) => {
        if (!made.has(sha)) made.set(sha, bench.now())
        const at = (after: number) => new Date(+made.get(sha)! + after * 60_000)
        return bench.now() < at(minutes)
          ? [{ ...ciCheck("pending", "e2e"), queued: true }]
          : [
              {
                ...ciCheck("failed", "e2e"),
                cancelled: true,
                startedAt: at(from),
                finishedAt: at(minutes),
              },
            ]
      }
    }

    it.each([
      ["when it was made", 0],
      ["when it was cancelled", DAY],
    ])("queues them again, with its start %s", async (_, from) => {
      const repo = await setUp([1, 2])
      e2e = cancelled(DAY, from)
      await bench.pass(2)
      await bench.pass()
      await bench.pass(DAY + 5)
      await bench.pass()
      expect(started()).toBe(2)
      expect(await states(repo, 1, 2)).toEqual(["checking", "checking"])
      e2e = () => [ciCheck("passed", "e2e")]
      await over(repo, 1, 2)
      expect(await states(repo, 1, 2)).toEqual(["merged", "merged"])
      expect(await batches(repo)).toHaveLength(1)
    })

    it("asks a person after three days, and blames nobody", async () => {
      const repo = await setUp([1])
      e2e = cancelled(DAY)
      await bench.pass(2)
      await bench.pass()
      for (let i = 0; i < 4; i++) {
        await bench.pass(DAY + 5)
        await bench.pass(2)
      }
      expect(started()).toBe(3)
      const run = await bench.run(repo.id)
      expect(run).toMatchObject({ state: "stopped", failures: [] })
      expect(run.outcome).toContain(BATCH.noMachine)
    })

    it.each<[string, () => typeof e2e]>([
      [
        "a job fails too",
        () => {
          const e2e = cancelled(DAY)
          return (...at) => [...e2e(...at), ciCheck("failed", "lint")]
        },
      ],
      ["it ran into its time limit", () => cancelled(DAY + 60, DAY)],
      ["somebody cancelled it", () => cancelled(30)],
    ])("still takes it for a failure where %s", async (_, checks) => {
      const repo = await setUp([1, 2])
      e2e = checks()
      await bench.pass(2)
      await bench.pass()
      await bench.pass(DAY + 65)
      await bench.pass()
      expect((await batches(repo))[0]).toMatchObject({ state: "split" })
    })

    it("queues them again at once where they were cancelled, three times", async () => {
      const repo = await setUp([1, 2])
      e2e = () => [
        { ...ciCheck("pending", "e2e"), cancelled: true, stopped: true },
      ]
      await over(repo, 1, 2)
      expect(started()).toBe(3)
      const run = await bench.run(repo.id)
      expect(run).toMatchObject({ state: "stopped", failures: [] })
      expect(run.outcome).toContain(BATCH.cancelled)
      expect(await batches(repo)).toHaveLength(1)
      expect(bench.sessions()).toEqual([])
    })

    it("does not take them for a trial that ran", async () => {
      const repo = await setUp([], { batching: false, batchProven: [] })
      e2e = cancelled(DAY)
      const trial = { repoId: repo.id, orgId: repo.orgId }
      await tryBatching(test.db, { ...trial, now: bench.now() })
      await bench.pass()
      await bench.pass()
      await bench.pass(DAY + 5)
      await bench.pass(11)
      expect(await batches(repo)).toMatchObject([
        { state: "stopped", outcome: BATCH.noMachine },
      ])
    })
  })

  it("is built again where the target branch moved", async () => {
    const repo = await setUp([1, 2])
    e2e = () => [ciCheck("pending", "e2e")]
    await bench.pass(2)
    const before = (await batches(repo))[0]!
    moveMain(repo, "sha:hotfix")
    e2e = () => [ciCheck("passed", "e2e")]
    await bench.pass()
    expect(await states(repo, 1, 2)).toEqual(["checking", "checking"])
    expect(mainOf(repo)).toBe("sha:hotfix")
    const after = (await batches(repo))[0]!
    expect(after).toMatchObject({ id: before.id, baseSha: "sha:hotfix" })
    await over(repo, 1, 2)
    expect(await states(repo, 1, 2)).toEqual(["merged", "merged"])
    expect(fakes.forge.contents.get(mainOf(repo)!)).toContain("sha:hotfix")
  })

  it("lands nothing where the target branch moves in the last moment", async () => {
    const repo = await setUp([1])
    await bench.pass(2)
    const advance = fakes.forge.advanceBranch
    fakes.forge.advanceBranch = async (...args) => {
      moveMain(repo, "sha:hotfix")
      fakes.forge.advanceBranch = advance
      return advance(...args)
    }
    await bench.pass(2)
    expect(mainOf(repo)).toBe("sha:hotfix")
    expect(await states(repo, 1)).toEqual(["checking"])
    await over(repo, 1)
    expect(await states(repo, 1)).toEqual(["merged"])
  })

  it("goes on without one that got a new commit", async () => {
    const repo = await setUp([1, 2])
    e2e = () => [ciCheck("pending", "e2e")]
    await bench.pass(2)
    fakes.forge.heads.set(`${repo.fullName}:topic-2`, "sha:other")
    e2e = () => [ciCheck("passed", "e2e")]
    await over(repo, 1, 2)
    expect(await states(repo, 1)).toEqual(["merged"])
    expect((await bench.run(repo.id, 2)).state).not.toBe("merged")
    const inside = fakes.forge.contents.get(mainOf(repo)!)
    expect(inside).not.toContain("sha:topic-2")
    expect(inside).not.toContain("sha:other")
  })

  it("lands the others where one is put on hold", async () => {
    const repo = await setUp([1, 2, 3])
    e2e = () => [ciCheck("pending", "e2e")]
    await bench.pass(2)
    await test.db.pullHold.create({
      data: { repoId: repo.id, prNumber: 2, byName: "Kim" },
    })
    e2e = () => [ciCheck("passed", "e2e")]
    await over(repo, 1, 3)
    expect(await states(repo, 1, 3)).toEqual(["merged", "merged"])
    expect((await bench.run(repo.id, 2)).state).not.toBe("merged")
    expect(fakes.forge.contents.get(mainOf(repo)!)).not.toContain("sha:topic-2")
  })

  it("leaves one out that clashes with another, for a later batch", async () => {
    const repo = await setUp([1, 2, 3])
    fakes.forge.clashing.push(["sha:topic-1", "sha:topic-2"])
    await bench.pass(2)
    expect(await batches(repo)).toMatchObject([
      { members: [{ number: 1 }, { number: 3 }] },
    ])
    fakes.forge.clashing = []
    await over(repo, 1, 2, 3)
    expect(await states(repo, 1, 2, 3)).toEqual(Array(3).fill("merged"))
    expect(await batches(repo)).toHaveLength(2)
  })

  it("blames nobody for a failure that passes on another try", async () => {
    const repo = await setUp([1])
    const first = new Set<string>()
    e2e = (_, sha) => {
      if (first.size === 0) first.add(sha)
      return [ciCheck(first.has(sha) ? "failed" : "passed", "e2e")]
    }
    await over(repo, 1)
    expect(await states(repo, 1)).toEqual(["merged"])
    expect(tested.size).toBe(2)
  })

  it("blames nobody for what fails on the target branch too", async () => {
    const repo = await setUp([1])
    e2e = () => [ciCheck("failed", "e2e")]
    await bench.pass(2)
    for (let i = 0; i < 4; i++) await bench.pass(2)
    expect(await states(repo, 1)).toEqual(["checking"])
    expect(await entries(repo)).toMatchObject([
      { redBase: "sha:main", verdict: null, batchId: null },
    ])
    // Its own, the same again, and the branch alone. Then no more there.
    expect(runs()).toEqual([topics(1), topics(1), []])
    await bench.pass(30)
    expect(tested.size).toBe(3)
    e2e = () => [ciCheck("passed", "e2e")]
    moveMain(repo, "sha:repaired")
    await over(repo, 1)
    expect(await states(repo, 1)).toEqual(["merged"])
  })

  it.each([
    ["never ran", () => [ciCheck("passed", "lint")]],
    ["was skipped", () => [{ ...ciCheck("passed", "e2e"), skipped: true }]],
  ])("does not land where a slow check %s", async (_, checks) => {
    const repo = await setUp([1])
    e2e = checks
    await bench.pass(2)
    await bench.pass(5)
    expect(await states(repo, 1)).toEqual(["checking"])
    await bench.pass(6)
    const run = await bench.run(repo.id)
    expect(run.state).toBe("stopped")
    expect(run.outcome).toContain("e2e did not run on kaido-batch/main")
    expect(mainOf(repo)).toBeUndefined()
  })

  describe("with a required check", () => {
    const lint = (extra: object = {}) => ({
      ...ciCheck("passed", "lint"),
      ...extra,
    })
    const settings = { requiredChecks: ["lint"] }

    it.each([
      ["never ran", []],
      ["was skipped only there", [lint({ skipped: true })]],
    ])("does not land where it %s", async (_, checks) => {
      const repo = await setUp([1], settings)
      e2e = () => [ciCheck("passed", "e2e"), ...checks]
      await bench.pass(2)
      await bench.pass(5)
      await bench.pass(6)
      const run = await bench.run(repo.id)
      expect(run.state).toBe("stopped")
      expect(run.outcome).toContain("lint did not run on kaido-batch/main")
      expect(mainOf(repo)).toBeUndefined()
    })

    it("lands once it passed too, also where it comes last", async () => {
      const repo = await setUp([1], settings)
      await bench.pass(2)
      await bench.pass(5)
      expect(await states(repo, 1)).toEqual(["checking"])
      e2e = () => [ciCheck("passed", "e2e"), lint()]
      await bench.pass()
      expect(await states(repo, 1)).toEqual(["merged"])
    })

    it("lands where the workflow skips it on the pull request too", async () => {
      const repo = await setUp([1], settings)
      const skipped = [
        lint({ skipped: true }),
        { ...ciCheck("passed", "e2e"), skipped: true },
      ]
      fakes.forge.checks.set("sha:topic-1", skipped)
      e2e = () => [ciCheck("passed", "e2e"), lint({ skipped: true })]
      await over(repo, 1)
      expect(await states(repo, 1)).toEqual(["merged"])
    })
  })

  describe("whose slow check needs a job that is on no list", () => {
    const settings = { requiredChecks: ["lint"] }
    const lint = ciCheck("passed", "lint")
    const build = (extra: object = {}) => ({
      ...ciCheck("pending", "build"),
      ...extra,
    })

    it("waits while that is queued and while it runs", async () => {
      const repo = await setUp([1], settings)
      e2e = () => [lint, build({ queued: true })]
      await bench.pass(2)
      for (let hour = 0; hour < 5; hour++) await bench.pass(60)
      expect(await batches(repo)).toMatchObject([
        { state: "testing", queued: true },
      ])
      const startedAt = bench.now()
      e2e = () => [lint, build({ startedAt })]
      for (let i = 0; i < 5; i++) await bench.pass(10)
      expect(await states(repo, 1)).toEqual(["checking"])
      e2e = () => [lint, ciCheck("passed", "build"), ciCheck("passed", "e2e")]
      await over(repo, 1)
      expect(await states(repo, 1)).toEqual(["merged"])
      expect(started()).toBe(1)
    })

    it.each([
      ["is done", () => ciCheck("passed", "build")],
      ["runs too long", () => build()],
    ])("still stops once that %s and it did not run", async (_, last) => {
      const repo = await setUp([1], settings)
      e2e = () => [lint, build({ queued: true })]
      await bench.pass(2)
      await bench.pass(60)
      e2e = () => [lint, last()]
      for (let i = 0; i < 9; i++) await bench.pass(10)
      const run = await bench.run(repo.id)
      expect(run.state).toBe("stopped")
      expect(run.outcome).toContain("e2e did not run on kaido-batch/main")
    })

    it("asks a person when no machine took that in 3 days", async () => {
      const repo = await setUp([1], settings)
      e2e = () => [lint, build({ queued: true })]
      await bench.pass(2)
      await bench.pass(3 * 24 * 60)
      await bench.pass()
      const run = await bench.run(repo.id)
      expect(run.state).toBe("stopped")
      expect(run.outcome).toContain(BATCH.noMachine)
    })

    it("is queued again where GitHub cancelled that after a day", async () => {
      const repo = await setUp([1], settings)
      e2e = () => [lint, build({ queued: true })]
      await bench.pass(2)
      await bench.pass(24 * 60)
      const finishedAt = bench.now()
      const cancelled = { ...ciCheck("failed", "build"), cancelled: true }
      e2e = () => [
        lint,
        { ...cancelled, startedAt: finishedAt, finishedAt },
        { ...ciCheck("passed", "e2e"), skipped: true },
      ]
      await bench.pass()
      expect(started()).toBe(2)
      expect(await states(repo, 1)).toEqual(["checking"])
    })
  })

  it("is not built again without end where the target branch keeps moving", async () => {
    const repo = await setUp([1])
    e2e = () => [ciCheck("pending", "e2e")]
    await bench.pass(2)
    for (let i = 0; i < 20; i++) {
      moveMain(repo, `sha:move-${i}`)
      await bench.pass()
    }
    // The last one built is tested to its end.
    expect(started()).toBe(4)
    e2e = () => [ciCheck("passed", "e2e")]
    for (let i = 20; i < 50; i++) {
      moveMain(repo, `sha:move-${i}`)
      await bench.pass()
    }
    expect(started()).toBe(7)
    const run = await bench.run(repo.id)
    expect(run.state).toBe("stopped")
    expect(run.outcome).toContain("main moved each time")
  })

  it("lands what it tested once the target branch is quiet", async () => {
    const repo = await setUp([1])
    e2e = () => [ciCheck("pending", "e2e")]
    await bench.pass(2)
    for (let i = 0; i < 10; i++) {
      moveMain(repo, `sha:move-${i}`)
      await bench.pass()
    }
    e2e = () => [ciCheck("passed", "e2e")]
    await over(repo, 1)
    expect(await states(repo, 1)).toEqual(["merged"])
    expect(started()).toBe(5)
  })

  it("waits for a machine as long as any other check", async () => {
    const repo = await setUp([1])
    e2e = () => [{ ...ciCheck("pending", "e2e"), queued: true }]
    await bench.pass(2)
    for (let hour = 0; hour < 13; hour++) await bench.pass(60)
    expect(await batches(repo)).toMatchObject([
      { state: "testing", queued: true },
    ])
    e2e = () => [ciCheck("pending", "e2e")]
    await bench.pass(50)
    e2e = () => [ciCheck("passed", "e2e")]
    await bench.pass()
    expect(await states(repo, 1)).toEqual(["merged"])
  })

  it("tests what must be alone by itself", async () => {
    const repo = await setUp([1])
    await open(repo, 2, ["prisma/migrations/1/migration.sql"])
    await open(repo, 3, ["src/1.ts"])
    await open(repo, 4)
    await over(repo, 1, 2, 3, 4)
    expect(await states(repo, 1, 2, 3, 4)).toEqual(Array(4).fill("merged"))
    const members = (await batches(repo)).map((batch) =>
      (batch.members as { number: number }[]).map(({ number }) => number),
    )
    expect(members).toEqual([[1, 4], [2], [3]])
  })

  it("says that a branch rule is in the way", async () => {
    const repo = await setUp([1])
    fakes.forge.refuseAdvance = true
    await over(repo, 1)
    expect((await bench.run(repo.id)).outcome).toContain("A branch rule")
  })
})

describe("a restart", () => {
  it("halfway a build starts it again", async () => {
    const repo = await setUp([1, 2])
    const merge = fakes.forge.mergeBranch
    let count = 0
    fakes.forge.mergeBranch = async (...args) => {
      if (++count === 2) throw new Error("killed")
      return merge(...args)
    }
    await bench.pass(2)
    expect(await batches(repo)).toMatchObject([{ state: "building" }])
    await over(repo, 1, 2)
    expect(await states(repo, 1, 2)).toEqual(["merged", "merged"])
    expect(runs()).toContainEqual(topics(1, 2))
    expect(await batches(repo)).toHaveLength(1)
  })

  it("after the push lands nothing twice and loses nobody", async () => {
    const repo = await setUp([1, 2])
    await bench.pass(2)
    const { sha } = (await batches(repo))[0]!
    const advance = fakes.forge.advanceBranch
    fakes.forge.advanceBranch = async (...args) => {
      await advance(...args)
      throw new Error("killed")
    }
    await bench.pass(2)
    expect(await batches(repo)).toMatchObject([{ state: "landing" }])
    await bench.pass()
    expect(await states(repo, 1, 2)).toEqual(["merged", "merged"])
    expect(await batches(repo)).toMatchObject([{ state: "landed" }])
    expect(bench.calls("advanceBranch")).toHaveLength(1)
    expect(mainOf(repo)).toBe(sha)
  })
})

describe("a person", () => {
  const by = (repo: Repo) => ({
    orgId: repo.orgId,
    by: "by Kim",
    now: bench.now(),
  })

  it("sees what is in the batch and takes one out", async () => {
    const repo = await setUp([1, 2])
    e2e = () => [ciCheck("pending", "e2e")]
    await bench.pass(2)
    await readPulls(test.db, bench.now())
    const { items } = await listOpenPulls(test.db, repo.orgId, {}, bench.now())
    expect(items.find(({ number }) => number === 1)).toMatchObject({
      batch: { state: "testing", members: [1, 2] },
      waitsFor: BATCH.testing([2]),
      needsYou: false,
      ready: false,
    })
    const out = await takeOut(test.db, {
      ...by(repo),
      repoId: repo.id,
      number: 1,
    })
    expect(out.ok).toBe(true)
    expect(await bench.run(repo.id, 1)).toMatchObject({
      state: "stopped",
      outcome: "Not merged. Taken out of the batch by Kim.",
    })
    e2e = () => [ciCheck("passed", "e2e")]
    await over(repo, 2)
    expect(await states(repo, 1, 2)).toEqual(["stopped", "merged"])
    expect(fakes.forge.contents.get(mainOf(repo)!)).not.toContain("sha:topic-1")
  })

  it("stops a batch", async () => {
    const repo = await setUp([1, 2])
    e2e = () => [ciCheck("pending", "e2e")]
    await bench.pass(2)
    const { id } = (await batches(repo))[0]!
    const other = await makeRepo(test.db)
    const strange = await stopBatch(test.db, { ...by(other), batchId: id })
    expect(strange.ok).toBe(false)
    expect((await stopBatch(test.db, { ...by(repo), batchId: id })).ok).toBe(
      true,
    )
    expect(await states(repo, 1, 2)).toEqual(["stopped", "stopped"])
    await bench.pass()
    expect(leftBranches()).toEqual([])
    expect(mainOf(repo)).toBeUndefined()
  })
})

describe("one that fails in another way at its last test", () => {
  const HANG = "e2e (lifecycle)"
  const DOWNLOAD = "e2e (downloads)"
  const jobs = [HANG, DOWNLOAD]
  /** What fails at each test with this commit, one after another. */
  function script(head: string, ...tests: string[][]) {
    const order: string[] = []
    e2e = (inside, sha) => {
      const isIn = inside.includes(head)
      if (isIn && !order.includes(sha)) order.push(sha)
      const failing = isIn ? (tests[order.indexOf(sha)] ?? []) : []
      return jobs.map((name) => ({
        ...ciCheck(failing.includes(name) ? "failed" : "passed", name),
        url: `https://ci.example/${sha}/${name === HANG ? "hang" : "download"}`,
      }))
    }
  }
  const seenOf = async (repo: Repo, number: number) =>
    ((await bench.run(repo.id, number)).failures as { checks: unknown[] }[])[0]!
      .checks
  const slow = { slowChecks: jobs, batchProven: jobs, fixingEnabled: true }

  it("goes back with all that failed, the one that repeats first", async () => {
    const repo = await setUp([1, 2, 3, 4], slow)
    script("sha:topic-1", [HANG], [HANG], [HANG], [DOWNLOAD])
    await over(repo, 1, 2, 3, 4)
    expect(await states(repo, 2, 3, 4)).toEqual(Array(3).fill("merged"))
    const seen = await seenOf(repo, 1)
    expect(seen).toMatchObject([
      {
        name: HANG,
        url: expect.stringMatching(/hang$/),
        seen: { with: { failed: 3, ran: 4 }, repeats: true },
      },
      {
        name: DOWNLOAD,
        url: expect.stringMatching(/download$/),
        seen: { with: { failed: 1, ran: 4 }, repeats: false },
      },
    ])
    expect((seen[0] as { seen: { links: string[] } }).seen.links).toHaveLength(
      2,
    )
    expect((await bench.run(repo.id, 1)).taskText).toMatch(
      /failed in 3 of 4 runs with this change, and in 0 of \d runs? without it/,
    )
  })

  it("does not merge where the last test passes, but goes back", async () => {
    const repo = await setUp([1, 2], slow)
    // It passed without the change: on the target branch's own commit.
    fakes.forge.checks.set(
      "sha:main",
      jobs.map((name) => ciCheck("passed", name)),
    )
    script("sha:topic-1", [HANG], [HANG], [])
    await over(repo, 1, 2)
    expect(await states(repo, 2)).toEqual(["merged"])
    expect((await bench.run(repo.id, 1)).state).not.toBe("merged")
    // Once is not enough, so the target branch was tested by itself too.
    expect(await seenOf(repo, 1)).toMatchObject([
      {
        name: HANG,
        seen: {
          with: { failed: 2, ran: 3 },
          without: { failed: 0, ran: 2 },
          repeats: true,
        },
      },
    ])
  })

  it.each([
    ["passes", []],
    ["fails in another way", [DOWNLOAD]],
  ])(
    "is not blamed where the last test %s and the target branch fails too",
    async (_, last) => {
      const repo = await setUp([1, 2], slow)
      fakes.forge.checks.set("sha:main", [
        ciCheck("passed", HANG),
        ciCheck(last.length > 0 ? "failed" : "passed", DOWNLOAD),
      ])
      script("sha:topic-1", [HANG], [HANG], last)
      const checks = e2e
      // It fails now and then: its one pass there was chance.
      e2e = (inside, sha) =>
        inside.some((one) => one.startsWith("sha:topic"))
          ? checks(inside, sha)
          : jobs.map((name) => ciCheck("failed", name))
      await until(async () =>
        (await batches(repo)).some(
          ({ outcome }) => outcome === BATCH.baseFails("main"),
        ),
      )
      expect((await bench.run(repo.id, 1)).failures).toEqual([])
      expect(await states(repo, 1)).toEqual(["checking"])
      // Once the target branch is another one, it is tested again and lands.
      moveMain(repo, "sha:repaired")
      await over(repo, 1)
      expect(await states(repo, 1)).toEqual(["merged"])
    },
  )

  it("lands where the check never ran without it", async () => {
    const repo = await setUp([1, 2], slow)
    script("sha:topic-1", [HANG], [HANG], [])
    await over(repo, 1, 2)
    expect(await states(repo, 1, 2)).toEqual(["merged", "merged"])
  })

  it("goes back also where the last failure is the target branch's too", async () => {
    const repo = await setUp([1, 2], slow)
    script("sha:topic-1", [HANG], [HANG], [DOWNLOAD])
    const checks = e2e
    e2e = (inside, sha) =>
      inside.some((one) => one.startsWith("sha:topic"))
        ? checks(inside, sha)
        : [ciCheck("passed", HANG), ciCheck("failed", DOWNLOAD)]
    await until(
      async () => (await bench.run(repo.id, 1)).state !== "checking",
      20,
    )
    expect(await seenOf(repo, 1)).toMatchObject([
      { name: HANG },
      { name: DOWNLOAD, seen: { without: { failed: 1 } } },
    ])
  })

  it("lands where the target branch was repaired meanwhile", async () => {
    const repo = await setUp([1, 2], slow)
    script("sha:topic-1", [HANG], [HANG])
    await until(async () => started() === 3)
    moveMain(repo, "sha:repaired")
    await over(repo, 1, 2)
    expect(await states(repo, 1, 2)).toEqual(["merged", "merged"])
  })

  /** Its session ran the job again and waits for the checks. */
  async function ranAgain(repo: Repo) {
    await until(async () => (await bench.run(repo.id, 1)).state === "running")
    fakes.fixer.set((await bench.run(repo.id, 1)).sessionId!, {
      state: "turn_ended",
      lastMessage: { text: "KAIDO-WAIT: checks\nThe network was down." },
    })
  }

  it("lands after its session ran a job again, once it passed twice", async () => {
    const repo = await setUp([1], slow)
    script("sha:topic-1", [HANG], [HANG])
    await ranAgain(repo)
    await until(async () => (await states(repo, 1))[0] === "merged")
    // Twice alone and the branch by itself, then twice more.
    expect(started()).toBe(5)
  })

  it.each([
    ["fails and then passes", [[HANG], []]],
    ["passes and then fails", [[], [HANG]]],
  ])("does not land after that where it %s", async (_, later) => {
    const repo = await setUp([1], slow)
    script("sha:topic-1", [HANG], [HANG], ...later)
    await ranAgain(repo)
    const failuresOf = async () =>
      (await bench.run(repo.id, 1)).failures as { checks: unknown[] }[]
    await until(async () => (await failuresOf()).length === 2)
    expect(await states(repo, 1)).not.toEqual(["merged"])
    expect((await failuresOf()).at(-1)!.checks).toMatchObject([
      { name: HANG, seen: { with: { failed: 3, ran: 4 }, repeats: true } },
    ])
  })

  it("is held to what failed before also with others and after a press", async () => {
    const repo = await setUp([1], { ...slow, fixingEnabled: false })
    script("sha:topic-1", [HANG], [HANG])
    await over(repo, 1)
    expect(await states(repo, 1)).toEqual(["stopped"])
    await open(repo, 1)
    await open(repo, 2)
    // The target branch moved meanwhile: it is the same change still.
    moveMain(repo, "sha:other")
    const before = started()
    await over(repo, 1, 2)
    expect(await states(repo, 1, 2)).toEqual(["merged", "merged"])
    expect(started()).toBe(before + 2)
  })

  it("starts anew once its code changed", async () => {
    const repo = await setUp([1], { ...slow, fixingEnabled: false })
    script("sha:topic-1", [HANG], [HANG])
    await over(repo, 1)
    const before = started()
    await open(repo, 1, undefined, "topic-1-repaired")
    await over(repo, 1)
    expect(await states(repo, 1)).toEqual(["merged"])
    expect(started()).toBe(before + 1)
  })

  it("does not go round for ever where it keeps failing", async () => {
    const repo = await setUp([1], slow)
    script("sha:topic-1", ...Array(40).fill([HANG]))
    await until(async () => {
      const run = await bench.run(repo.id, 1)
      if (run.state === "running") {
        fakes.fixer.set(run.sessionId!, {
          state: "turn_ended",
          lastMessage: {
            text: "KAIDO-WAIT: checks\nThe network was down.",
            at: new Date(+bench.now() + 1000).toISOString(),
          },
        })
      }
      return run.blockedOn !== null
    })
    expect((await bench.run(repo.id, 1)).blockedOn).toContain(
      `twice in a row for the same reason: ${HANG}`,
    )
  })

  describe("as a fix of Kaido's own", () => {
    /** Back with its session, after a batch with one other. */
    async function sentBack(...later: string[][]) {
      const at = await fix(jobs)
      const head = `sha:${at.branch}`
      const join = async (number: number) => {
        bench.open(at.repo.fullName, number, { checks: own, base: "dev" })
        const asked = await requestMerge(test.db, {
          orgId: at.repo.orgId,
          repoId: at.repo.id,
          number,
          head: `sha:topic-${number}`,
          base: "dev",
          by: "Kim",
          mcp: false,
          fix: false,
          acceptNoChecks: false,
          now: bench.now(),
        })
        if (!asked.ok) throw new Error(asked.message)
      }
      fakes.forge.patches.set(`${at.repo.fullName}#91`, [
        { path: "src/91.ts", patch: null },
      ])
      // The first one keeps the others waiting, so they are tested together.
      e2e = () => jobs.map((name) => ciCheck("pending", name))
      await join(90)
      await until(async () => (await at.read()).ciState === "in a batch")
      await join(91)
      await bench.pass(2)
      script(head, [HANG], [HANG], [DOWNLOAD], ...later)
      await until(async () => (await at.read()).ciState === "failed")
      await until(async () => (await at.read()).state === "session_running")
      return at
    }
    const heard = async (at: {
      read: () => Promise<{ sessionId: string | null }>
    }) =>
      fakes.fixer.sessions.get((await at.read()).sessionId!)!.messages.at(-1)!
    const waits = async (at: {
      read: () => Promise<{ sessionId: string | null }>
    }) =>
      fakes.fixer.set((await at.read()).sessionId!, {
        state: "turn_ended",
        lastMessage: {
          text: "KAIDO-WAIT: checks\nThe download broke off.",
          at: new Date(+bench.now() + 1000).toISOString(),
        },
      })

    it("tells the session of all, and tests anew after it waited", async () => {
      const at = await sentBack()
      const message = await heard(at)
      expect(message).toContain(CHECKS.inBatch)
      expect(message).toContain("failed in 2 of 3 runs with this change")
      expect(message.indexOf(HANG)).toBeGreaterThan(0)
      expect(message.indexOf(HANG)).toBeLessThan(message.indexOf(DOWNLOAD))
      await waits(at)
      await until(async () => (await at.read()).state === "merged")
    })

    it("asks a person when the same repeats, and recommends no merge", async () => {
      const at = await sentBack([HANG], [HANG])
      await waits(at)
      await until(async () => (await at.read()).state === "pr_for_human")
      const run = await at.read()
      expect(run.ciState).toBe("failed in its batch")
      expect(run.outcome).toContain(CHECKS.outcome.same)
      expect(run.outcome).toContain(`${HANG} failed in 4 of 5 runs`)
      const { number, title } = fakes.forge.pullRequests.at(-1)!
      bench.open(at.repo.fullName, number, {
        checks: own,
        head: at.branch,
        title,
        isBot: true,
      })
      fakes.forge.checks.set(`sha:${at.branch}`, own)
      await readPulls(test.db, new Date(+bench.now() + 60 * 60_000))
      const { items } = await listOpenPulls(
        test.db,
        at.repo.orgId,
        {},
        bench.now(),
      )
      const row = items.find((item) => item.fixRun !== null)!
      expect(row.opinion).toMatchObject({
        verdict: "fix",
        summary: expect.stringContaining(HANG),
      })
      expect(row.ask?.recommended.action).not.toBe("merge")
    })

    it("counts another failure as another reason", async () => {
      const at = await sentBack([DOWNLOAD], [DOWNLOAD])
      await waits(at)
      await until(async () => (await at.read()).state !== "session_running")
      await until(async () =>
        ["session_running", "pr_for_human"].includes((await at.read()).state),
      )
      expect((await at.read()).state).toBe("session_running")
    })
  })
})

describe("the setting", () => {
  const save = (repo: Repo, change: object) =>
    saveFixSetup(test.db, {
      repoId: repo.id,
      orgId: repo.orgId,
      enabled: repo.fixingEnabled,
      strategy: "pr",
      baseBranch: "main",
      ...change,
    })
  const off = { batching: false, batchProven: [] }

  it("needs a trial that saw the slow checks run", async () => {
    const repo = await setUp([], off)
    expect(await save(repo, { batching: true })).toMatchObject({
      ok: false,
      field: "slowChecks",
    })
    // What ran on the main branch itself proves nothing.
    fakes.forge.checks.set("sha:main", [ciCheck("passed", "e2e")])
    e2e = () => [{ ...ciCheck("passed", "e2e"), skipped: true }]
    const trial = { repoId: repo.id, orgId: repo.orgId }
    await tryBatching(test.db, { ...trial, now: bench.now() })
    await bench.pass()
    await bench.pass(11)
    expect(await batches(repo)).toMatchObject([{ state: "stopped" }])
    expect((await save(repo, { batching: true })).ok).toBe(false)
    e2e = () => [ciCheck("pending", "e2e")]
    await tryBatching(test.db, { ...trial, now: bench.now() })
    await bench.pass()
    await bench.pass()
    expect((await save(repo, { batching: true })).ok).toBe(true)
    expect(leftBranches()).toEqual([])
    expect(mainOf(repo)).toBeUndefined()
    expect((await save(repo, { slowChecks: ["other"] })).ok).toBe(false)
  })

  it("off, merges as before", async () => {
    const repo = await setUp([1], { ...off, slowChecks: [] })
    await bench.pass(3)
    expect(await states(repo, 1)).toEqual(["merged"])
    expect(bench.calls("mergePullRequest")).toHaveLength(1)
    expect(bench.calls("createBranch")).toEqual([])
    expect(await batches(repo)).toEqual([])
  })

  it("off, still takes no skipped slow check for passed", async () => {
    const repo = await setUp([1], off)
    await bench.pass(3)
    await bench.pass(61)
    const run = await bench.run(repo.id)
    expect(run).toMatchObject({ state: "stopped", missingChecks: ["e2e"] })
    expect(bench.calls("mergePullRequest")).toEqual([])
  })

  it("turned off halfway, ends the batch and lets its members go on", async () => {
    const repo = await setUp([1])
    e2e = () => [ciCheck("pending", "e2e")]
    await bench.pass(2)
    fakes.forge.checks.set("sha:topic-1", [ciCheck("passed", "e2e")])
    expect((await save(repo, { batching: false })).ok).toBe(true)
    await bench.pass()
    await bench.pass()
    expect(await batches(repo)).toMatchObject([{ state: "stopped" }])
    expect(await states(repo, 1)).toEqual(["merged"])
    expect(await entries(repo)).toEqual([])
    expect(leftBranches()).toEqual([])
  })
})

async function fix(slowChecks = ["e2e"]) {
  const app = await makeApp(test.db)
  const repo = await makeRepo(test.db, {
    appId: app.id,
    strategy: "merge_dev",
    targetBranch: "dev",
    batching: true,
    slowChecks,
    batchProven: slowChecks,
  })
  fakes.forge.branches.add(`${repo.fullName}:dev`)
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
  const read = () =>
    test.db.fixRun.findUniqueOrThrow({ where: { id: made.fixRun.id } })
  await bench.pass()
  const branch = "claude/task-1"
  fakes.forge.branches.add(`${repo.fullName}:${branch}`)
  fakes.forge.checks.set(branch, own)
  fakes.fixer.set((await read()).sessionId!, { state: "turn_ended", branch })
  const issueOf = () =>
    test.db.issue.findUniqueOrThrow({ where: { id: issue.id } })
  return { repo, read, branch, issueOf }
}

describe("a fix of Kaido's own", () => {
  it("lands in a batch, holds no place meanwhile, and is over", async () => {
    const at = await fix()
    e2e = () => [ciCheck("pending", "e2e")]
    await until(async () => (await at.read()).ciState === "in a batch")
    await bench.pass()
    expect(await batches(at.repo)).toMatchObject([
      { base: "dev", state: "testing" },
    ])
    e2e = () => [ciCheck("passed", "e2e")]
    await until(async () => (await at.read()).state === "merged")
    expect(bench.calls("mergePullRequest")).toEqual([])
    expect((await at.issueOf()).status).not.toBe("fix_running")
  })

  it("goes back to its session with the check that failed", async () => {
    const at = await fix()
    bad.add(`sha:${at.branch}`)
    await until(async () => (await at.read()).state === "session_running", 5)
    await until(async () => (await at.read()).ciState === "in a batch")
    await until(async () => (await at.read()).ciState === "failed")
    const run = await at.read()
    expect(["queued", "session_running"]).toContain(run.state)
    expect(JSON.stringify(run)).toContain("e2e")
  })

  it.each(["issue", "pull request"])(
    "leaves the batch once its %s is on hold, and the others land",
    async (what) => {
      const at = await fix()
      e2e = () => [ciCheck("pending", "e2e")]
      await until(async () => (await at.read()).ciState === "in a batch")
      const { issueId, prNumber } = await at.read()
      // However it got there: nothing but the hold itself is stored.
      if (what === "issue") {
        await test.db.issue.update({
          where: { id: issueId },
          data: { heldAt: bench.now(), heldByName: "Kim" },
        })
      } else {
        await test.db.pullHold.create({
          data: { repoId: at.repo.id, prNumber: prNumber!, byName: "Kim" },
        })
      }
      e2e = () => [ciCheck("passed", "e2e")]
      for (let i = 0; i < 10; i++) await bench.pass()
      expect(await entries(at.repo)).toEqual([])
      expect(
        (await batches(at.repo)).filter(({ state }) =>
          ["building", "testing", "landing"].includes(state),
        ),
      ).toEqual([])
      expect((await at.read()).state).not.toBe("merged")
    },
  )

  it("goes to a person once it is taken out", async () => {
    const at = await fix()
    e2e = () => [ciCheck("pending", "e2e")]
    await until(async () => (await at.read()).ciState === "in a batch")
    const { prNumber } = await at.read()
    const out = await takeOut(test.db, {
      orgId: at.repo.orgId,
      repoId: at.repo.id,
      number: prNumber!,
      by: "by Kim",
      now: bench.now(),
    })
    expect(out.ok).toBe(true)
    expect(await at.read()).toMatchObject({
      state: "pr_for_human",
      outcome: "Taken out of the batch by Kim.",
    })
  })
})
