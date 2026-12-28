import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { RESTARTS_AT_ONCE } from "@/lib/core/fix/restart"
import { timelineOf } from "@/lib/core/fix/store"
import { PULL_RUN } from "@/lib/strings/pulls"
import { createTestDb, type TestDb } from "@/test/db"
import { resetOverrides, useFakes } from "@/test/fakes"
import { ciCheck, MINUTE, pullBench } from "@/test/pulls"

import { startPullCare } from "./care"
import { requestMerge } from "./merge"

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

const cancelled = {
  ...ciCheck("pending", "e2e"),
  cancelled: true,
  stopped: true,
}
const press = (
  repo: Repo,
  fix = false,
  {
    number = 1,
    acceptMissing,
  }: { number?: number; acceptMissing?: string[] } = {},
) =>
  requestMerge(test.db, {
    orgId: repo.orgId,
    repoId: repo.id,
    number,
    head: `sha:topic-${number}`,
    base: "main",
    fix,
    acceptNoChecks: false,
    acceptMissing,
    by: "Kim",
    mcp: false,
    now: bench.now(),
  })
const pushes = () => bench.calls("pushEmpty").length
/** The checks of the commit that is there now. */
const checks = async (repo: Repo, ...rows: ReturnType<typeof ciCheck>[]) =>
  fakes.forge.checks.set((await bench.run(repo.id)).headSha, rows)

describe("a pull request whose checks were cancelled", () => {
  it("has them run again after a press, and merges without the fixer", async () => {
    const repo = await bench.repo()
    bench.open(repo.fullName, 1, { checks: [cancelled] })
    expect(await press(repo)).toMatchObject({ ok: true })
    await bench.pass()
    // A newer run may still show.
    expect(pushes()).toBe(0)
    await bench.pass(2)
    expect(pushes()).toBe(1)
    expect(await bench.run(repo.id)).toMatchObject({
      state: "checking",
      startSha: "sha:topic-1",
      blockedOn: null,
    })
    // None has shown on the new commit so far, which is not green.
    await bench.pass(5)
    expect((await bench.run(repo.id)).state).toBe("checking")
    await checks(repo, ciCheck("passed", "e2e"))
    await bench.pass(3)
    expect((await bench.run(repo.id)).state).toBe("merged")
    expect(bench.sessions()).toEqual([])
  })

  it("waits for what still runs, and lets a real failure go to the fixer", async () => {
    const repo = await bench.repo()
    bench.open(repo.fullName, 1, { checks: [cancelled, ciCheck("pending")] })
    await press(repo, true)
    await bench.pass(5)
    expect(pushes()).toBe(0)
    await checks(repo, cancelled, ciCheck("failed"))
    await bench.pass(3)
    await bench.pass()
    expect(pushes()).toBe(0)
    expect(bench.sessions()).toHaveLength(1)
  })

  it("tells a person after two tries, and still merges once they pass", async () => {
    const repo = await bench.repo()
    bench.open(repo.fullName, 1, { checks: [cancelled] })
    await press(repo)
    for (let i = 0; i < 5; i++) {
      await bench.pass(3)
      await checks(repo, cancelled)
    }
    expect(pushes()).toBe(2)
    const run = await bench.run(repo.id)
    expect(run).toMatchObject({
      state: "checking",
      blockedOn: PULL_RUN.keepsCancelled(true),
      stuck: { code: "late" },
      failures: [],
    })
    expect(bench.sessions()).toEqual([])
    await checks(repo, ciCheck("passed", "e2e"))
    fakes.forge.commits.set(`${repo.fullName}:${run.headSha}...main`, [])
    for (let i = 0; i < 3; i++) await bench.pass(11)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  /** One whose earlier run gave up on "test", which ran before the fixer. */
  async function withoutTest() {
    const repo = await bench.repo()
    bench.open(repo.fullName, 1, { checks: [cancelled] })
    fakes.forge.checks.set("sha:before", [
      ciCheck("failed"),
      ciCheck("passed", "e2e"),
    ])
    const earlier = new Date(+bench.now() - 60 * MINUTE)
    await test.db.pullRun.create({
      data: {
        orgId: repo.orgId,
        repoId: repo.id,
        prNumber: 1,
        title: "Change 1",
        headRef: "topic-1",
        baseRef: "main",
        state: "stopped",
        trigger: "merge",
        startSha: "sha:before",
        headSha: "sha:topic-1",
        missingChecks: ["test"],
        createdAt: earlier,
        updatedAt: earlier,
      },
    })
    expect(await press(repo)).toMatchObject({ ok: false })
    expect(await press(repo, false, { acceptMissing: ["test"] })).toMatchObject(
      { ok: true },
    )
    return repo
  }

  it("still merges without the checks a person said to merge without", async () => {
    const repo = await withoutTest()
    await bench.pass(3)
    await checks(repo, cancelled)
    await bench.pass(3)
    expect(pushes()).toBe(2)
    await checks(repo, ciCheck("passed", "e2e"))
    await bench.pass(3)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("asks for them again where more than that commit was added", async () => {
    const repo = await withoutTest()
    await bench.pass(3)
    expect(pushes()).toBe(1)
    // As after the base branch was brought in.
    const { id } = await bench.run(repo.id)
    await test.db.pullRun.update({
      where: { id },
      data: { headSha: "sha:other" },
    })
    fakes.forge.heads.set(`${repo.fullName}:topic-1`, "sha:other")
    await checks(repo, ciCheck("passed", "e2e"))
    await bench.pass(61)
    expect(await bench.run(repo.id)).toMatchObject({
      state: "stopped",
      missingChecks: ["test"],
    })
  })

  describe("many at once", () => {
    const ALL = [1, 2, 3, 4, 5, 6, 7, 8]

    async function pressed(data: Parameters<typeof bench.repo>[0] = {}) {
      const repo = await bench.repo(data)
      for (const number of ALL) {
        bench.open(repo.fullName, number, { checks: [cancelled] })
        expect(await press(repo, false, { number })).toMatchObject({ ok: true })
      }
      return repo
    }
    /** Of those whose checks were started again, on their newest commit. */
    async function restarted(repo: Repo, row: ReturnType<typeof ciCheck>) {
      const runs = await test.db.pullRun.findMany({
        where: { repoId: repo.id, state: "checking", blockedOn: null },
      })
      for (const { headSha } of runs) {
        if (headSha.startsWith("empty:")) fakes.forge.checks.set(headSha, [row])
      }
    }

    it("starts a few, and the next ones as those are done", async () => {
      const repo = await pressed()
      await bench.pass(3)
      expect(pushes()).toBe(RESTARTS_AT_ONCE)
      await bench.pass(3)
      expect(pushes()).toBe(RESTARTS_AT_ONCE)
      for (let i = 0; i < 8; i++) {
        await restarted(repo, ciCheck("passed", "e2e"))
        const before = pushes()
        await bench.pass(3)
        expect(pushes() - before).toBeLessThanOrEqual(RESTARTS_AT_ONCE)
      }
      expect(pushes()).toBe(ALL.length)
      expect(await test.db.pullRun.count({ where: { state: "merged" } })).toBe(
        ALL.length,
      )
    })

    it("lets the next ones go where something keeps cancelling the first", async () => {
      const repo = await pressed()
      for (let i = 0; i < 20; i++) {
        await bench.pass(3)
        await restarted(repo, cancelled)
      }
      expect(pushes()).toBe(2 * ALL.length)
      expect(
        await test.db.pullRun.count({
          where: { blockedOn: PULL_RUN.keepsCancelled(true) },
        }),
      ).toBe(ALL.length)
    })
  })

  it("pushes to no fork, and to no branch that others go into", async () => {
    const repo = await bench.repo()
    bench.open(repo.fullName, 1, { checks: [cancelled] })
    bench.open(repo.fullName, 2, { base: "topic-1" })
    await press(repo)
    await bench.pass(3)
    expect(pushes()).toBe(0)
    expect((await bench.run(repo.id)).blockedOn).toBe(
      PULL_RUN.keepsCancelled(true),
    )
  })

  it("is taken up by the rule without a session, and not without end", async () => {
    const repo = await bench.repo()
    bench.open(repo.fullName, 1, { checks: [cancelled] })
    const care = () =>
      startPullCare(test.db, {
        orgId: repo.orgId,
        trigger: "schedule",
        now: bench.now(),
      })
    fakes.forge.openPulls.get(`${repo.fullName}#1`)!.headByPerson = false
    for (let round = 0; round < 4; round++) {
      await care()
      for (let i = 0; i < 6; i++) {
        await bench.pass(3)
        await checks(repo, cancelled)
      }
    }
    // Two runs, each with two tries.
    expect(await test.db.pullRun.count()).toBe(2)
    expect(pushes()).toBe(4)
    expect(bench.sessions()).toEqual([])
    const run = await bench.run(repo.id)
    expect(run).toMatchObject({
      state: "stopped",
      outcome: PULL_RUN.keepsCancelled(false),
    })
    expect(timelineOf(run).map(({ event }) => event)).toContain(
      PULL_RUN.restarted,
    )
  })
})
