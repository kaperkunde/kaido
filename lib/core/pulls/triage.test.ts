import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { tick as readPulls } from "@/lib/core/pulls/read"
import { JUDGE, MERGE, PULLS, TRIAGE } from "@/lib/strings/pulls"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeFixRun, makeIssue } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { mcpCall } from "@/test/mcp"
import { ciCheck, MINUTE, pullBench } from "@/test/pulls"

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
type Row = {
  number: number
  kind: string
  action: string | null
  reason: string
  head: string
  dependsOn: number | null
  merge: { runId: string; by: string | null } | null
  notAutomatic: string | null
  acceptIssue: string | null
}
type Plan = {
  groups: { repo: string; base: string; pullRequests: Row[] }[]
  counts: Record<string, number>
  total: number
  automation: {
    started: number
    limit: number
    freeAt: string | null
    enabled: boolean
  }
}
type Result = {
  number: number
  outcome: string
  says: string
  runId: string | null
}

const green = { checks: [ciCheck("passed")] }

/** What Kaido's model said of the newest commit. */
const says = (
  repo: Repo,
  prNumber: number,
  verdict: "merge" | "fix" | "close",
  base = "main",
) =>
  test.db.pullOpinion.create({
    data: {
      repoId: repo.id,
      prNumber,
      headSha: `sha:topic-${prNumber}`,
      baseRef: base,
      verdict,
      summary: `Says ${verdict}.`,
      madeAt: bench.now(),
      pending: false,
    },
  })

async function call<T>(repo: Repo, tool: string, args: object = {}) {
  const org = await test.db.organization.findUniqueOrThrow({
    where: { id: repo.orgId },
  })
  const admin =
    (await test.db.user.findFirst({ where: { name: "Kim" } })) ??
    (await makeAdmin(test.db, { name: "Kim" }))
  const result = await mcpCall({ db: test.db, admin }, tool, {
    organization: org.slug,
    ...args,
  })
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
  return result.structuredContent as T
}

/** The forge is read again, and then sorted. */
async function plan(repo: Repo, args: object = {}) {
  await test.db.pullRequestSnapshot.updateMany({ data: { triedAt: null } })
  await readPulls(test.db, bench.now())
  const found = await call<Plan>(repo, "triage_pull_requests", args)
  const rows = found.groups.flatMap((group) => group.pullRequests)
  return {
    ...found,
    of: (number: number) => rows.find((row) => row.number === number)!,
  }
}

const choose = (
  repo: Repo,
  number: number,
  action: "merge" | "fix" | "close",
  extra: object = {},
) => ({
  repoId: repo.id,
  number,
  action,
  head: `sha:topic-${number}`,
  base: "main",
  ...extra,
})

const decide = async (repo: Repo, choices: object[], dryRun?: boolean) =>
  (
    await call<{ results: Result[] }>(repo, "decide_pull_requests", {
      choices,
      ...(dryRun === undefined ? {} : { dryRun }),
    })
  ).results

describe("sorting the open pull requests", () => {
  it("offers what Kaido recommends, and leaves the rest to a person", async () => {
    const repo = await bench.repo({ requiredChecks: ["test"] })
    const name = repo.fullName
    bench.open(name, 1, green)
    bench.open(name, 2)
    bench.open(name, 3, green)
    bench.open(name, 4, green)
    bench.open(name, 5, { ...green, ownBranch: false })
    bench.open(name, 6, { ...green, draft: true })
    bench.open(name, 7, green)
    bench.open(name, 8, { ...green, base: "topic-1" })
    bench.open(name, 9, { ...green, review: "required" })
    fakes.forge.patches.set(`${name}#7`, [
      { path: ".github/workflows/ci.yml", patch: null },
    ])
    for (const number of [1, 5, 7, 9]) await says(repo, number, "merge")
    await says(repo, 3, "close")
    await says(repo, 8, "merge", "topic-1")
    // No model is set up, so nobody looks at 4.
    const { of, groups, counts } = await plan(repo)
    expect(of(1)).toMatchObject({
      kind: "routine",
      action: "merge",
      reason: "Says merge.",
    })
    expect(of(2)).toMatchObject({ kind: "routine", action: "fix" })
    expect(of(3)).toMatchObject({ kind: "routine", action: "close" })
    expect(of(4)).toMatchObject({
      kind: "decision",
      action: null,
      reason: TRIAGE.noOpinion,
    })
    expect(of(5)).toMatchObject({ kind: "decision", reason: JUDGE.fork })
    expect(of(6)).toMatchObject({ kind: "waiting", action: null })
    expect(of(7)).toMatchObject({ kind: "decision", action: null })
    expect(of(8)).toMatchObject({
      kind: "decision",
      dependsOn: 1,
      reason: TRIAGE.stacked(1),
    })
    expect(of(9)).toMatchObject({
      kind: "decision",
      reason: JUDGE.review.required,
    })
    expect(groups.map(({ base }) => base).sort()).toEqual(["main", "topic-1"])
    expect(counts).toEqual({ decision: 5, routine: 3, at_work: 0, waiting: 1 })
  })

  it("shows a merge that was asked for as under way", async () => {
    const repo = await bench.repo({ requiredChecks: ["test"] })
    bench.open(repo.fullName, 1, { checks: [ciCheck("pending")] })
    await requestMerge(test.db, {
      ...choose(repo, 1, "merge"),
      orgId: repo.orgId,
      fix: false,
      acceptNoChecks: false,
      by: "Sam",
      mcp: false,
      now: bench.now(),
    })
    const { of } = await plan(repo)
    const run = await bench.run(repo.id)
    expect(of(1)).toMatchObject({
      kind: "at_work",
      merge: { runId: run.id, by: "Sam" },
    })
    // A second yes changes nothing.
    expect(await decide(repo, [choose(repo, 1, "merge")], false)).toMatchObject(
      [{ outcome: "already", runId: run.id }],
    )
    expect(await test.db.pullRun.count()).toBe(1)
  })

  it("says why the rule did nothing, and when it can again", async () => {
    const repo = await bench.repo()
    const org = { where: { id: repo.orgId } }
    bench.open(repo.fullName, 1)
    await test.db.organization.update({ ...org, data: { pullCare: false } })
    expect((await plan(repo)).of(1).notAutomatic).toBe(PULLS.careOff)

    await test.db.organization.update({
      ...org,
      data: { pullCare: true, pullRunsPerDay: 3 },
    })
    const before = await plan(repo)
    expect(before.automation).toMatchObject({ enabled: true, freeAt: null })

    const oldest = bench.now().getTime() - 20 * 60 * MINUTE
    await test.db.pullRun.createMany({
      data: Array.from({ length: 3 }, (_, i) => ({
        orgId: repo.orgId,
        repoId: repo.id,
        prNumber: 100 + i,
        title: "Another",
        headRef: "x",
        baseRef: "main",
        startSha: "x",
        headSha: "x",
        state: "passed" as const,
        trigger: "schedule" as const,
        createdAt: new Date(oldest + i * MINUTE),
      })),
    })
    const { of, automation } = await plan(repo)
    expect(of(1).notAutomatic).toBe(TRIAGE.auto.capped)
    expect(automation).toMatchObject({
      started: 3,
      limit: 3,
      freeAt: new Date(oldest + 24 * 60 * MINUTE).toISOString(),
    })
  })

  it("takes only the kind and the page asked for", async () => {
    const repo = await bench.repo()
    for (const number of [1, 2, 3]) bench.open(repo.fullName, number)
    const found = await plan(repo, { kind: "routine", offset: 1, limit: 1 })
    expect(found.total).toBe(3)
    expect(found.groups[0]!.pullRequests.map((row) => row.number)).toEqual([2])
  })
})

describe("deciding several at once", () => {
  async function three() {
    const repo = await bench.repo({ requiredChecks: ["test"] })
    bench.open(repo.fullName, 1, green)
    bench.open(repo.fullName, 2)
    bench.open(repo.fullName, 3, green)
    await says(repo, 1, "merge")
    await says(repo, 3, "close")
    await plan(repo)
    const choices = [
      choose(repo, 1, "merge"),
      choose(repo, 2, "fix"),
      choose(repo, 3, "close"),
    ]
    return { repo, choices }
  }

  it("changes nothing unless told to", async () => {
    const { repo, choices } = await three()
    const results = await decide(repo, choices)
    expect(results.map(({ outcome }) => outcome)).toEqual([
      "would_do",
      "would_do",
      "would_do",
    ])
    expect(bench.calls("mergePullRequest")).toEqual([])
    expect(bench.calls("closePullRequest")).toEqual([])
    expect(await test.db.pullRun.count()).toBe(0)
  })

  it("merges, has fixed and closes what was chosen", async () => {
    const { repo, choices } = await three()
    const results = await decide(repo, choices, false)
    expect(results.map(({ outcome }) => outcome)).toEqual([
      "done",
      "done",
      "done",
    ])
    expect(bench.calls("mergePullRequest")).toMatchObject([
      { args: [1, "sha:topic-1", { squashFirst: true }] },
    ])
    expect(bench.calls("closePullRequest")).toHaveLength(1)
    expect(await bench.run(repo.id, 2)).toMatchObject({
      state: "queued",
      merge: true,
      mergeBy: "Kim",
    })
  })

  it("goes on after one that changed or failed", async () => {
    const { repo, choices } = await three()
    // Its base changed since it was last read.
    fakes.forge.openPulls.get(`${repo.fullName}#1`)!.base = "release"
    fakes.forge.openPulls.get(`${repo.fullName}#3`)!.base = "release"
    const results = await decide(repo, choices, false)
    expect(results).toMatchObject([
      { number: 1, outcome: "refused", says: MERGE.changed },
      { number: 2, outcome: "done" },
      { number: 3, outcome: "refused", says: MERGE.changed },
    ])
    expect(bench.calls("mergePullRequest")).toEqual([])
    expect(bench.calls("closePullRequest")).toEqual([])
  })

  it("refuses another commit, another action and protected files", async () => {
    const { repo } = await three()
    await test.db.repo.update({
      where: { id: repo.id },
      data: { protectedPaths: ["infra/**"] },
    })
    fakes.forge.diffs.set(`${repo.fullName}:topic-1`, {
      files: ["infra/main.tf"],
      additions: 1,
      deletions: 1,
    })
    const results = await decide(
      repo,
      [
        choose(repo, 1, "merge"),
        choose(repo, 2, "fix", { head: "sha:older" }),
        choose(repo, 3, "merge"),
        choose(repo, 99, "merge"),
      ],
      false,
    )
    expect(results.map(({ outcome }) => outcome)).toEqual(
      Array(4).fill("refused"),
    )
    expect(results[0]!.says).toContain("infra/main.tf")
    expect(results[1]!.says).toBe(MERGE.changed)
    expect(await test.db.pullRun.count()).toBe(0)
    expect(bench.calls("mergePullRequest")).toEqual([])
  })

  it("leaves one that waits for a person's answer alone", async () => {
    const { repo } = await three()
    const { appId } = await test.db.appRepo.findFirstOrThrow({
      where: { repoId: repo.id },
    })
    const issue = await makeIssue(test.db, { appId })
    await makeFixRun(test.db, {
      issueId: issue.id,
      repoId: repo.id,
      state: "pr_for_human",
      prNumber: 1,
    })
    expect((await plan(repo)).of(1).kind).toBe("decision")
    expect(await decide(repo, [choose(repo, 1, "merge")], false)).toMatchObject(
      [{ outcome: "refused" }],
    )
  })

  describe("one whose issue needs a closer look", () => {
    /** The issue that Kaido's fixer made it for. */
    async function madeFor(
      repo: Repo,
      prNumber: number,
      data: Parameters<typeof makeIssue>[1],
    ) {
      const { appId } = await test.db.appRepo.findFirstOrThrow({
        where: { repoId: repo.id },
      })
      const issue = await makeIssue(test.db, { appId, ...data })
      await makeFixRun(test.db, {
        issueId: issue.id,
        repoId: repo.id,
        state: "cancelled",
        prNumber,
      })
      return issue
    }

    it.each([
      ["confidential", { confidential: true }],
      ["closed as won't fix", { status: "closed", closeReason: "wont_fix" }],
      ["closed as not a bug", { status: "closed", closeReason: "not_a_bug" }],
    ] as const)("asks for its reason: %s", async (_, data) => {
      const { repo, choices } = await three()
      for (const number of [1, 2, 3]) await madeFor(repo, number, data)
      const { of } = await plan(repo)
      const actions = ["merge", "fix", "close"]
      for (const [i, action] of actions.entries()) {
        const row = of(i + 1)
        expect(row).toMatchObject({ kind: "decision", action })
        expect(row.acceptIssue).toBeTruthy()
        expect(row.reason).toContain(row.acceptIssue)
      }

      // Picked with the rest, or with another reason than its own.
      const other = choices.map((one) => ({ ...one, acceptIssue: "Yes." }))
      for (const picked of [choices, other]) {
        for (const dryRun of [true, false]) {
          const results = await decide(repo, picked, dryRun)
          for (const [i, result] of results.entries()) {
            expect(result.outcome).toBe("refused")
            expect(result.says).toContain(of(i + 1).acceptIssue)
          }
        }
      }
      expect(bench.calls("mergePullRequest")).toEqual([])
      expect(bench.calls("closePullRequest")).toEqual([])
      expect(await test.db.pullRun.count()).toBe(0)

      const named = choices.map((one) => ({
        ...one,
        acceptIssue: of(one.number).acceptIssue,
      }))
      expect(
        (await decide(repo, named, false)).map(({ outcome }) => outcome),
      ).toEqual(["done", "done", "done"])
      expect(bench.calls("mergePullRequest")).toHaveLength(1)
    })

    it("stays routine for an open issue, or a fixed one", async () => {
      const { repo } = await three()
      await madeFor(repo, 1, { status: "open" })
      await madeFor(repo, 3, { status: "closed", closeReason: "fixed" })
      const { of } = await plan(repo)
      for (const number of [1, 3]) {
        expect(of(number)).toMatchObject({ kind: "routine", acceptIssue: null })
      }
    })

    it("counts each issue it was made for", async () => {
      const { repo } = await three()
      const first = await madeFor(repo, 1, { confidential: true })
      const second = await madeFor(repo, 1, {
        status: "closed",
        closeReason: "wont_fix",
      })
      const { acceptIssue } = (await plan(repo)).of(1)
      expect(acceptIssue).toContain(`${first.number}`)
      expect(acceptIssue).toContain(`${second.number}`)
    })
  })

  it("tries a merge again that got stuck, only when it is chosen", async () => {
    const { repo } = await three()
    await decide(repo, [choose(repo, 2, "fix")], false)
    const run = await bench.run(repo.id, 2)
    await test.db.pullRun.update({
      where: { id: run.id },
      data: {
        state: "checking",
        blockedOn: "It failed twice.",
        stuck: { code: "code" },
      },
    })
    expect((await plan(repo)).of(2)).toMatchObject({
      kind: "decision",
      action: "fix",
    })
    const [result] = await decide(repo, [choose(repo, 2, "fix")], false)
    expect(result).toMatchObject({ outcome: "done", runId: run.id })
    expect(await bench.run(repo.id, 2)).toMatchObject({
      state: "queued",
      blockedOn: null,
    })
  })

  it("has the fixer put right what the opinion found on a green one", async () => {
    const repo = await bench.repo({ requiredChecks: ["test"] })
    bench.open(repo.fullName, 1, green)
    await says(repo, 1, "fix")
    expect((await plan(repo)).of(1)).toMatchObject({
      kind: "routine",
      action: "fix",
    })
    expect(await decide(repo, [choose(repo, 1, "fix")], false)).toMatchObject([
      { outcome: "done" },
    ])
    expect(await bench.run(repo.id)).toMatchObject({
      state: "queued",
      toFix: "Says fix.",
    })
    expect(bench.calls("mergePullRequest")).toEqual([])
  })
})
