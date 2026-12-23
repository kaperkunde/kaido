import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { tick as readPulls } from "@/lib/core/pulls/read"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { mcpCall } from "@/test/mcp"
import { pullBench } from "@/test/pulls"

import { needsWork, startPullCare } from "./care"
import { droppedByRenovate } from "./dropped"
import { listOpenPulls } from "./list"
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
const WHY = "main already has the same change."

async function shown(repo: Repo) {
  await test.db.pullRequestSnapshot.deleteMany()
  await readPulls(test.db, bench.now())
  return (await listOpenPulls(test.db, repo.orgId, {}, bench.now())).items[0]
}

/** Merge was pressed, and the session says that it can be closed. */
async function recommended() {
  const repo = await bench.repo()
  const open = bench.open(repo.fullName, 1)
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
  fakes.fixer.set((await bench.run(repo.id)).sessionId!, {
    state: "turn_ended",
    lastMessage: { text: `KAIDO-CLOSE: ${WHY}` },
  })
  await bench.pass()
  return { repo, open }
}

async function close(repo: Repo, head = "sha:topic-1") {
  const admin = await makeAdmin(test.db, { name: "Kim" })
  const org = await test.db.organization.findUniqueOrThrow({
    where: { id: repo.orgId },
  })
  return mcpCall({ db: test.db, admin }, "close_pull_request", {
    organization: org.slug,
    repoId: repo.id,
    number: 1,
    head,
  })
}

describe("a pull request the fixer would close", () => {
  it("says why, and closes nothing by itself", async () => {
    const { repo } = await recommended()
    expect(await shown(repo)).toMatchObject({
      close: WHY,
      waitsFor: expect.stringContaining("can be closed"),
      fixer: { state: "stopped", outcome: `Not merged. ${WHY}` },
    })
    await bench.pass(3)
    expect(bench.calls("closePullRequest")).toEqual([])
    expect(bench.calls("mergePullRequest")).toEqual([])
    expect(bench.sessions()[0]!.run.task).toContain("KAIDO-CLOSE:")
  })

  it("no longer says so once somebody pushed", async () => {
    const { repo } = await recommended()
    fakes.forge.heads.set(`${repo.fullName}:topic-1`, "sha:new")
    expect(await shown(repo)).toMatchObject({ close: null })
  })

  it("is not looked at again by the rule", async () => {
    const { repo } = await recommended()
    await startPullCare(test.db, {
      orgId: repo.orgId,
      trigger: "schedule",
      now: bench.now(),
    })
    expect(await test.db.pullRun.count()).toBe(1)
  })

  it("is closed at one press, and leaves the list at once", async () => {
    const { repo, open } = await recommended()
    await shown(repo)
    expect((await close(repo, "sha:older")).isError).toBe(true)
    expect(open.state).toBe("open")
    expect((await close(repo)).structuredContent).toEqual({ already: false })
    expect(open.state).toBe("closed")
    const { items } = await listOpenPulls(test.db, repo.orgId)
    expect(items).toEqual([])
    expect((await close(repo)).structuredContent).toEqual({ already: true })
    expect(bench.calls("closePullRequest")).toHaveLength(1)
  })

  it("stops a merge that waits", async () => {
    const repo = await bench.repo()
    bench.open(repo.fullName, 1)
    await startPullCare(test.db, {
      orgId: repo.orgId,
      trigger: "schedule",
      now: bench.now(),
    })
    await bench.pass()
    await close(repo)
    expect((await bench.run(repo.id)).state).toBe("cancelled")
    expect(bench.sessions()[0]).toMatchObject({ stopped: true })
  })
})

describe("an update that Renovate gave up on", () => {
  const by = (author: string, title: string, isBot = true) =>
    droppedByRenovate({ author, title, isBot })

  it("is known by its author and its title together", () => {
    expect(by("renovate", "Update ws to v8 - abandoned")).toBe(true)
    expect(by("renovate[bot]", "Update ws to v8 - autoclosed")).toBe(true)
    expect(by("renovate", "Update ws to v8")).toBe(false)
    expect(by("renovate", "Update abandoned - abandoned things")).toBe(false)
    expect(by("sam", "Update ws to v8 - abandoned", false)).toBe(false)
    expect(by("renovate-fan[bot]", "Update ws - abandoned")).toBe(false)
  })

  it("gets no session from the rule", async () => {
    const repo = await bench.repo()
    bench.open(repo.fullName, 1, { author: "renovate" })
    const listed = await fakes.forge.listOpenPullRequests(repo.fullName)
    if (!listed.ok) throw new Error(listed.message)
    const pull = { ...listed.pullRequests[0]!, isBot: true }
    expect(needsWork(pull)).toBe(true)
    expect(needsWork({ ...pull, title: "Update ws - abandoned" })).toBe(false)
  })
})
