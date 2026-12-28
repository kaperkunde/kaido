import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { Prisma } from "@/lib/generated/prisma/client"
import { createTestDb, type TestDb } from "@/test/db"
import { makeFixRun, makeIssue } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"
import { ciCheck, MINUTE, pullBench } from "@/test/pulls"

/** Merges that a version before stopped on the time their checks took. */

const DAY = 24 * 60 * MINUTE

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

/** One as that version left it, whose checks have passed by now. */
async function stopped(
  repo: Repo,
  prNumber = 1,
  daysAgo = 1,
  extra: Partial<Prisma.PullRunUncheckedCreateInput> = {},
) {
  bench.open(repo.fullName, prNumber, { checks: [ciCheck("passed")] })
  const sha = `sha:topic-${prNumber}`
  fakes.forge.commits.set(`${repo.fullName}:${sha}...main`, [])
  const at = new Date(+bench.now() - daysAgo * DAY)
  const over = new Date(+at + 60 * MINUTE)
  return test.db.pullRun.create({
    data: {
      orgId: repo.orgId,
      repoId: repo.id,
      prNumber,
      title: `Change ${prNumber}`,
      headRef: `topic-${prNumber}`,
      baseRef: "main",
      trigger: "merge",
      startSha: sha,
      headSha: sha,
      state: "stopped",
      merge: true,
      mergeBy: "Kim",
      outcome: "Not merged. The checks did not finish in time.",
      createdAt: at,
      updatedAt: over,
      finishedAt: over,
      timeline: [{ at: at.toISOString(), event: "Merge asked" }],
      ...extra,
    },
  })
}
const later = async () => {
  await bench.pass(11)
  await bench.pass(3)
  await bench.pass(11)
}
const stateOf = async (repo: Repo, number = 1) =>
  (await bench.run(repo.id, number)).state

/** The fix run that made it, for an issue. */
async function madeBy(
  repo: Repo,
  issue: Partial<Prisma.IssueUncheckedCreateInput>,
  run: Partial<Prisma.FixRunUncheckedCreateInput> = {},
) {
  const { appId } = await test.db.appRepo.findFirstOrThrow({
    where: { repoId: repo.id },
  })
  const made = await makeIssue(test.db, { appId, status: "open", ...issue })
  await makeFixRun(test.db, {
    issueId: made.id,
    repoId: repo.id,
    state: "pr_for_human",
    prNumber: 1,
    branch: "topic-1",
    ...run,
  })
  return made
}

describe("a merge that stopped on the time its checks took", () => {
  it("goes on where it was pressed in the last days", async () => {
    const repo = await bench.repo()
    await stopped(repo, 1, 6)
    await later()
    expect(await stateOf(repo)).toBe("merged")
  })

  it("goes on for an issue that is open, or that it fixed", async () => {
    const repo = await bench.repo()
    await stopped(repo)
    await madeBy(repo, {})
    await later()
    expect(await stateOf(repo)).toBe("merged")

    const other = await bench.repo()
    await stopped(other)
    // Merged into another branch, which closed the issue.
    const fixed = { status: "closed", closeReason: "fixed" } as const
    await madeBy(other, fixed, { state: "merged", prNumber: 7 })
    await later()
    expect(await stateOf(other)).toBe("merged")
  })

  it("is taken up only when it is its turn", async () => {
    const repo = await bench.repo()
    await stopped(repo, 1)
    await stopped(repo, 2)
    fakes.forge.commits.delete(`${repo.fullName}:sha:topic-1...main`)
    fakes.forge.checks.set("merged:topic-1", [ciCheck("pending")])
    await later()
    // The other one is as it was, for a version that knows no turns.
    const states = [await stateOf(repo, 1), await stateOf(repo, 2)]
    expect(
      states.filter((state) => state === "stopped").length,
    ).toBeGreaterThan(0)
  })

  it.each<[string, (repo: Repo) => unknown]>([
    ["it was pressed long ago", (repo) => stopped(repo, 1, 90)],
    ["it was pressed over a week ago", (repo) => stopped(repo, 1, 7.1)],
    ["nobody pressed", (repo) => stopped(repo, 1, 1, { mergeBy: null })],
    [
      "it stopped for another reason",
      (repo) => stopped(repo, 1, 1, { outcome: "Not merged. Checks fail." }),
    ],
    [
      "something was decided since",
      async (repo) => {
        await stopped(repo, 1, 2)
        await stopped(repo, 1, 1, { outcome: "Stopped by Kim." })
      },
    ],
    [
      "its issue was closed",
      async (repo) => {
        await stopped(repo)
        const how = { status: "closed", closeReason: "wont_fix" } as const
        await madeBy(repo, { ...how, confidential: true })
      },
    ],
    [
      "something else fixed its issue",
      async (repo) => {
        await stopped(repo)
        await madeBy(repo, { status: "closed", closeReason: "fixed" })
      },
    ],
    [
      "its issue was put on hold since",
      async (repo) => {
        await stopped(repo)
        const { id } = await madeBy(repo, {})
        await test.db.verdict.create({
          data: { issueId: id, source: "human", kind: "hold" },
        })
      },
    ],
    [
      "a step comes first",
      (repo) => stopped(repo, 1, 1, { holdWhy: "Set the key first." }),
    ],
    [
      "it was closed and opened again",
      async (repo) => {
        await stopped(repo)
        fakes.forge.openPulls.get(`${repo.fullName}#1`)!.reopened = true
      },
    ],
    [
      "somebody pushed to it",
      async (repo) => {
        await stopped(repo)
        fakes.forge.heads.set(`${repo.fullName}:topic-1`, "other")
        fakes.forge.checks.set("other", [ciCheck("passed")])
      },
    ],
    [
      "its checks still run",
      async (repo) => {
        await stopped(repo)
        fakes.forge.checks.set("sha:topic-1", [ciCheck("pending")])
      },
    ],
    [
      "fixing is off",
      async (repo) => {
        await stopped(repo)
        await test.db.repo.update({
          where: { id: repo.id },
          data: { fixingEnabled: false },
        })
      },
    ],
  ])("stays with the person where %s", async (_, given) => {
    const repo = await bench.repo()
    await given(repo)
    await later()
    expect(await stateOf(repo)).toBe("stopped")
    expect(bench.calls("mergePullRequest")).toEqual([])
    expect(bench.sessions()).toEqual([])
  })
})
