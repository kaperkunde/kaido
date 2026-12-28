import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { timelineOf } from "@/lib/core/fix/store"
import { PULL_RUN } from "@/lib/strings/pulls"
import { createTestDb, type TestDb } from "@/test/db"
import { resetOverrides, useFakes } from "@/test/fakes"
import { ciCheck, pullBench } from "@/test/pulls"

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
const press = (repo: Repo, fix = false) =>
  requestMerge(test.db, {
    orgId: repo.orgId,
    repoId: repo.id,
    number: 1,
    head: "sha:topic-1",
    base: "main",
    fix,
    acceptNoChecks: false,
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
