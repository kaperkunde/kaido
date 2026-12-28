import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { createTestDb, type TestDb } from "@/test/db"
import { resetOverrides, useFakes } from "@/test/fakes"
import { ciCheck, pullBench } from "@/test/pulls"

import { startPullCare } from "./care"
import { listOpenPulls } from "./list"
import { requestMerge, type MergeInput } from "./merge"
import { tick as readPulls } from "./read"
import { stopPullRun } from "./stop"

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

const GREEN = [ciCheck("passed")]

async function setUp(pull: Pull = {}, data = {}) {
  const repo = await bench.repo(data)
  const open = bench.open(repo.fullName, 1, {
    checks: GREEN,
    mergeable: false,
    ...pull,
  })
  return { repo, open }
}
type Open = Awaited<ReturnType<typeof setUp>>["open"]

/** The list is read again, and the scheduler comes round. */
async function seen(minutes = 6) {
  await bench.pass(minutes)
  await readPulls(test.db, bench.now())
  await bench.pass()
  await bench.pass()
}
const card = async (repo: Repo) =>
  (await listOpenPulls(test.db, repo.orgId, {}, bench.now())).items[0]!
const runs = () => test.db.pullRun.count()

/** The session solves them, and its checks pass. */
async function solves(
  repo: Repo,
  open: Open,
  push: Parameters<typeof bench.push>[1] = {},
) {
  await bench.push(repo.id, push)
  await bench.pass()
  open.mergeable = true
  await bench.pass(3)
}

async function says(repo: Repo, text: string) {
  const { sessionId } = await bench.run(repo.id)
  fakes.fixer.set(sessionId!, {
    state: "turn_ended",
    lastMessage: { text },
  })
  await bench.pass()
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

const CHOICE = `KAIDO-ABANDON: needs_person
KAIDO-ASK: ${JSON.stringify({
  summary: "Both sides changed the export.",
  question: "Main took the export out, and this one extends it. Keep it?",
  recommended: { action: "fix", answer: "Keep the export" },
})}`

describe("conflicts of one that nobody approved yet", () => {
  it("are solved without a question, and then it can be merged", async () => {
    const { repo, open } = await setUp()
    await readPulls(test.db, bench.now())
    expect(await card(repo)).toMatchObject({
      needsYou: false,
      ask: null,
      waitsFor: "Its conflicts with main get solved first, without you",
    })
    await seen()
    await solves(repo, open)
    expect(await bench.run(repo.id)).toMatchObject({
      state: "passed",
      merge: false,
    })
    expect(merges()).toEqual([])
    expect(await runs()).toBe(1)
  })

  it("are solved each time the base branch moves on", async () => {
    const { repo, open } = await setUp()
    for (let time = 1; time <= 3; time++) {
      open.mergeable = false
      await seen()
      expect(await runs()).toBe(time)
      await solves(repo, open)
    }
  })

  it("come to a person with the reason where the sides contradict", async () => {
    const { repo, open } = await setUp()
    await seen()
    expect(bench.sessions()[0]!.run.task).toContain("contradict each other")
    await says(repo, CHOICE)
    await seen()
    expect(await runs()).toBe(1)
    expect(await card(repo)).toMatchObject({
      needsYou: true,
      ask: { question: expect.stringContaining("Keep it?") },
    })

    // Their yes reaches the next session, which merges.
    expect(await press(repo, { fix: true })).toMatchObject({ ok: true })
    await bench.pass()
    expect(bench.sessions()[1]!.run.task).toContain("Keep the export")
    await solves(repo, open)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("come to a person where a protected file would change", async () => {
    const { repo } = await setUp({}, { protectedPaths: ["infra/**"] })
    await seen()
    await bench.push(repo.id, { files: ["infra/main.tf"] })
    await bench.pass()
    await seen()
    expect(await runs()).toBe(1)
    const { needsYou, waitsFor } = await card(repo)
    expect(needsYou).toBe(true)
    expect(waitsFor).toContain("protected files: infra/main.tf")
    expect(bench.calls("advanceBranch")).toEqual([])
  })

  it("may merge a protected file it changes just as before", async () => {
    const { repo, open } = await setUp({}, { protectedPaths: ["infra/**"] })
    await seen()
    const { branch } = await bench.push(repo.id, { files: ["infra/main.tf"] })
    const change = {
      files: ["infra/main.tf"],
      changes: [{ path: "infra/main.tf", patch: "@@ -1 +1 @@\n-a\n+b" }],
      additions: 1,
      deletions: 1,
    }
    for (const head of ["topic-1", branch]) {
      fakes.forge.diffs.set(`${repo.fullName}:main...${head}`, change)
    }
    await bench.pass()
    open.mergeable = true
    await bench.pass(3)
    expect((await bench.run(repo.id)).state).toBe("passed")
  })

  it("are left alone once a person stopped the run", async () => {
    const { repo } = await setUp()
    await seen()
    const { id } = await bench.run(repo.id)
    await stopPullRun(test.db, id, repo.orgId, "Kim", bench.now())
    await seen()
    expect(await runs()).toBe(1)
    expect((await card(repo)).needsYou).toBe(true)
  })

  it.each<[string, Pull, object]>([
    ["failing checks", { checks: [ciCheck("failed")] }, {}],
    ["a fork", { ownBranch: false }, {}],
    ["fixing off", {}, { fixingEnabled: false }],
    ["a shared branch", { head: "dev" }, { targetBranch: "dev" }],
  ])("are still a person's with %s", async (_, pull, data) => {
    const { repo } = await setUp(pull, data)
    await seen()
    expect(await runs()).toBe(0)
    expect((await card(repo)).needsYou).toBe(true)
  })

  it("are still a person's where the work on pull requests is off", async () => {
    const { repo } = await setUp()
    await test.db.organization.updateMany({ data: { pullCare: false } })
    await seen()
    expect(await runs()).toBe(0)
    expect((await card(repo)).needsYou).toBe(true)
  })

  it("count towards the organization's own limit for a day", async () => {
    const { repo } = await setUp()
    bench.open(repo.fullName, 2, { checks: GREEN, mergeable: false })
    await test.db.organization.updateMany({ data: { pullRunsPerDay: 1 } })
    await seen()
    await seen()
    expect(await runs()).toBe(1)
    await test.db.organization.updateMany({ data: { pullRunsPerDay: 2 } })
    await seen()
    expect(await runs()).toBe(2)
  })

  it("are left to Renovate for a day", async () => {
    const { repo } = await setUp({ author: "renovate[bot]", isBot: true })
    await seen()
    await seen()
    expect(await runs()).toBe(0)
    expect((await card(repo)).needsYou).toBe(false)
    await seen(24 * 60)
    expect(await runs()).toBe(1)
  })
})

describe("conflicts of one whose merge is settled", () => {
  it("need no other yes from an assistant", async () => {
    const { repo, open } = await setUp()
    expect(await press(repo, { mcp: true })).toMatchObject({ state: "queued" })
    await bench.pass()
    await solves(repo, open)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("are solved also where only the merge was agreed to", async () => {
    const { repo, open } = await setUp({
      mergeable: true,
      checks: [ciCheck("pending")],
    })
    await press(repo, { mcp: true })
    open.mergeable = false
    fakes.forge.checks.set("sha:topic-1", GREEN)
    await bench.pass(3)
    await bench.pass()
    await solves(repo, open)
    expect((await bench.run(repo.id)).state).toBe("merged")
  })

  it("end it where somebody else pushed", async () => {
    const { repo } = await setUp()
    await press(repo)
    fakes.forge.heads.set(`${repo.fullName}:topic-1`, "sha:theirs")
    await bench.pass()
    expect((await bench.run(repo.id)).state).toBe("stopped")
    expect(bench.sessions()).toEqual([])
  })

  it("are solved where the team's rule merges it", async () => {
    const { repo, open } = await setUp({ mergeable: true })
    await test.db.organization.updateMany({ data: { pullJudge: true } })
    await startPullCare(test.db, {
      orgId: repo.orgId,
      trigger: "schedule",
      now: bench.now(),
    })
    await bench.pass()
    open.mergeable = false
    await says(repo, "KAIDO-VERDICT: merge\nA patch update.")
    await bench.pass(3)
    await bench.pass()
    expect(bench.sessions()).toHaveLength(2)
    expect(bench.sessions()[1]!.run.task).not.toContain("asked for this pull")
    await solves(repo, open)
    expect(await bench.run(repo.id)).toMatchObject({
      state: "merged",
      mergeBy: null,
    })
  })

  describe("and that a version before dropped", () => {
    async function dropped() {
      const at = await setUp()
      const then = new Date(+bench.now() - 60 * 60_000)
      await test.db.pullRun.create({
        data: {
          orgId: at.repo.orgId,
          repoId: at.repo.id,
          prNumber: 1,
          title: "Change 1",
          headRef: "topic-1",
          baseRef: "main",
          trigger: "merge",
          state: "stopped",
          merge: true,
          mergeBy: "Kim",
          mayFix: false,
          outcome: "Not merged. It still has conflicts.",
          startSha: "sha:topic-1",
          headSha: "sha:topic-1",
          createdAt: then,
          updatedAt: then,
          finishedAt: then,
          timeline: [{ at: then.toISOString(), event: "Merge asked" }],
        },
      })
      return at
    }

    it("are solved, and it merges", async () => {
      const { repo, open } = await dropped()
      await seen()
      await bench.pass(3)
      await bench.pass()
      await solves(repo, open)
      expect(await bench.run(repo.id)).toMatchObject({
        state: "merged",
        mergeBy: "Kim",
      })
      expect(await runs()).toBe(1)
    })

    it("does not merge what was pushed since", async () => {
      const { repo, open } = await dropped()
      fakes.forge.heads.set(`${repo.fullName}:topic-1`, "sha:theirs")
      fakes.forge.checks.set("sha:theirs", GREEN)
      await seen()
      await solves(repo, open)
      expect(merges()).toEqual([])
      expect(await bench.run(repo.id)).toMatchObject({
        state: "passed",
        merge: false,
      })
    })
  })
})
