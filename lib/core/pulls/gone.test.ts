import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { fail } from "@kaperkunde/next-kit"

import { PULL_RUN } from "@/lib/strings/pulls"
import { createTestDb, type TestDb } from "@/test/db"
import { resetOverrides, useFakes } from "@/test/fakes"
import { pullBench } from "@/test/pulls"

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

const session = () => bench.sessions()[0]!

/** Two red ones: a session works on the first, the second waits for its place. */
async function working({ pressed = false } = {}) {
  const repo = await bench.repo({ parallelFixes: 1 })
  const pull = bench.open(repo.fullName, 1)
  if (pressed) {
    await requestMerge(test.db, {
      orgId: repo.orgId,
      repoId: repo.id,
      number: 1,
      head: "sha:topic-1",
      base: "main",
      fix: true,
      acceptNoChecks: false,
      by: "Kim",
      mcp: false,
      now: bench.now(),
    })
    await bench.pass()
  }
  bench.open(repo.fullName, 2)
  await startPullCare(test.db, {
    orgId: repo.orgId,
    trigger: "schedule",
    now: bench.now(),
  })
  await bench.pass()
  expect((await bench.run(repo.id)).state).toBe("running")
  expect((await bench.run(repo.id, 2)).state).toBe("queued")
  return { repo, pull }
}

describe("a pull request that is merged or closed while its session works", () => {
  it.each([
    ["merged", { merged: true }, "cancelled", PULL_RUN.mergedByOther],
    ["closed", { merged: false }, "stopped", PULL_RUN.closed],
  ])("%s: ends the run once and gives its place away", async (...row) => {
    const [, change, state, outcome] = row
    const { repo, pull } = await working()
    Object.assign(pull, { state: "closed", ...change })
    await bench.pass()
    const over = await bench.run(repo.id)
    expect(over).toMatchObject({ state, outcome, activeKey: null })
    expect(over.finishedAt).not.toBeNull()
    expect(session()).toMatchObject({ stopped: true, archived: true })
    await bench.pass()
    expect((await bench.run(repo.id, 2)).state).toBe("running")
    expect(await bench.run(repo.id)).toEqual(over)
    expect(bench.calls("mergePullRequest")).toEqual([])
  })

  it("counts a merge that was asked for as done, by somebody else", async () => {
    const { repo, pull } = await working({ pressed: true })
    Object.assign(pull, { state: "closed", merged: true })
    await bench.pass()
    expect(await bench.run(repo.id)).toMatchObject({
      state: "merged",
      outcome: PULL_RUN.mergedByOther,
      mergeBy: "Kim",
    })
  })

  it("ends also while the session waits for a person, or cannot be read", async () => {
    const { repo, pull } = await working()
    fakes.fixer.set("session_1", { state: "blocked", blockedOn: "Which one?" })
    await bench.pass()
    expect((await bench.run(repo.id)).state).toBe("blocked")
    fakes.fixer.down = true
    Object.assign(pull, { state: "closed", merged: true })
    await bench.pass()
    expect((await bench.run(repo.id)).state).toBe("cancelled")
  })

  it("goes on while the forge does not answer", async () => {
    const { repo, pull } = await working()
    Object.assign(pull, { state: "closed", merged: true })
    const read = fakes.forge.getPullRequest
    fakes.forge.getPullRequest = async () =>
      fail("UNAVAILABLE", "The forge did not answer.")
    await bench.pass()
    expect((await bench.run(repo.id)).state).toBe("running")
    expect(session().stopped).toBe(false)
    fakes.forge.getPullRequest = read
    await bench.pass()
    expect((await bench.run(repo.id)).state).toBe("cancelled")
  })
})
