import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { timelineOf } from "@/lib/core/fix/store"
import type { Prisma } from "@/lib/generated/prisma/client"
import { CLEANED } from "@/lib/strings/branches"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApp, makeFixRun, makeIssue, makeRepo } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { cleanBranches, isLasting } from "./clean"

let test: TestDb
let fakes: ReturnType<typeof useFakes>
let repo: Awaited<ReturnType<typeof makeRepo>>
let issueId: string

const BRANCH = "claude/task-1"
const HOUR = 60 * 60_000
const start = new Date("2027-01-01T12:00:00Z")
const after = (hours: number) => new Date(+start + hours * HOUR)

beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(async () => {
  resetOverrides()
  fakes = useFakes()
  await test.db.organization.deleteMany()
  const app = await makeApp(test.db)
  repo = await makeRepo(test.db, { appId: app.id })
  issueId = (await makeIssue(test.db, { appId: app.id })).id
})

type Pull = ReturnType<typeof fakes.forge.openPulls.get>

/** A fix that is over, with its branch and pull request 7. */
async function fixed(
  pull: Partial<NonNullable<Pull>> = {},
  run: Partial<Prisma.FixRunUncheckedCreateInput> = {},
) {
  const branch = run.branch ?? BRANCH
  fakes.forge.branches.add(`${repo.fullName}:${branch}`)
  fakes.forge.openPulls.set(`${repo.fullName}#7`, {
    state: "closed",
    merged: true,
    draft: false,
    title: "Fix",
    author: "kaido",
    head: branch,
    base: "main",
    ownBranch: true,
    mergeable: null,
    blocked: false,
    headByPerson: false,
    ...pull,
  })
  return makeFixRun(test.db, {
    issueId,
    repoId: repo.id,
    state: "merged",
    branch,
    prNumber: 7,
    finishedAt: start,
    ...run,
  })
}
const there = (branch = BRANCH) =>
  fakes.forge.branches.has(`${repo.fullName}:${branch}`)
const read = (id: string) => test.db.fixRun.findUniqueOrThrow({ where: { id } })
const deletes = () =>
  fakes.forge.calls.filter((call) => call.method === "deleteBranch")
/** All of it is in the base branch. */
const contained = () =>
  fakes.forge.commits.set(`${repo.fullName}:main...sha:${BRANCH}`, [])

describe("the branch of a fix that is over", () => {
  it("goes once it is merged, and the run says so and is else as it was", async () => {
    const run = await fixed()
    expect(await cleanBranches(test.db, start)).toBe(1)
    expect(there()).toBe(false)
    const now = await read(run.id)
    expect(now).toMatchObject({
      state: "merged",
      branch: BRANCH,
      branchSettled: true,
      updatedAt: run.updatedAt,
    })
    expect(timelineOf(now).at(-1)).toMatchObject({
      event: CLEANED.deleted,
      detail: BRANCH,
    })
    await cleanBranches(test.db, after(48))
    expect(deletes()).toHaveLength(1)
  })

  it("stays when something was pushed after the merge", async () => {
    await fixed({ headSha: "what-was-merged" })
    await cleanBranches(test.db, start)
    await cleanBranches(test.db, after(24))
    expect(there()).toBe(true)
  })

  it("goes after a close only when the base branch has all of it", async () => {
    const closed = { state: "closed", merged: false } as const
    await fixed(closed, { state: "cancelled" })
    await cleanBranches(test.db, start)
    expect(there()).toBe(true)
    contained()
    // Not looked at again at once.
    await cleanBranches(test.db, after(1))
    expect(there()).toBe(true)
    await cleanBranches(test.db, after(7))
    expect(there()).toBe(false)
  })

  it("stays when the forge cannot say what is on it", async () => {
    await fixed({ merged: false }, { state: "cancelled" })
    fakes.forge.commits.set(`${repo.fullName}:main...sha:${BRANCH}`, null)
    await cleanBranches(test.db, start)
    expect(there()).toBe(true)
  })

  it("stays while its pull request is open, however long", async () => {
    const run = await fixed(
      { state: "open", merged: false },
      { state: "failed", finishedAt: after(-2000) },
    )
    contained()
    await cleanBranches(test.db, start)
    expect(there()).toBe(true)
    expect((await read(run.id)).branchSettled).toBe(false)
  })

  it.each(["comes from it", "goes into it"])(
    "stays while another open pull request %s",
    async (how) => {
      const run = await fixed()
      const from = how === "comes from it"
      fakes.forge.openPulls.set(`${repo.fullName}#8`, {
        ...fakes.forge.openPulls.get(`${repo.fullName}#7`)!,
        state: "open",
        merged: false,
        head: from ? BRANCH : "topic",
        base: from ? "dev" : BRANCH,
      })
      await cleanBranches(test.db, start)
      expect(there()).toBe(true)
      expect((await read(run.id)).branchSettled).toBe(false)
    },
  )

  it("stays when it is protected, or belongs to a fork", async () => {
    await fixed()
    fakes.forge.protectedBranches.add(`${repo.fullName}:${BRANCH}`)
    await cleanBranches(test.db, start)
    expect(there()).toBe(true)
    fakes.forge.protectedBranches.clear()
    fakes.forge.openPulls.get(`${repo.fullName}#7`)!.ownBranch = false
    await cleanBranches(test.db, after(7))
    expect(there()).toBe(true)
  })

  it.each(["release/1.2", "deploy-eu", "dev", "production", "next-v2"])(
    "stays when it is called %s",
    async (branch) => {
      await fixed({}, { branch })
      await cleanBranches(test.db, start)
      expect(there(branch)).toBe(true)
      expect(deletes()).toEqual([])
    },
  )

  it("knows the fix setup's branches, and a session's that only names a release", () => {
    const setup = { baseBranch: "trees", targetBranch: "forest" }
    expect(isLasting("trees", setup)).toBe(true)
    expect(isLasting("forest", setup)).toBe(true)
    expect(isLasting("claude/release-notes", setup)).toBe(false)
    expect(isLasting("developer-docs", setup)).toBe(false)
  })

  it("stays while another fix is at it, or builds on it", async () => {
    const run = await fixed()
    const next = await makeFixRun(test.db, {
      issueId,
      repoId: repo.id,
      state: "queued",
      branch: BRANCH,
    })
    await cleanBranches(test.db, start)
    expect(there()).toBe(true)
    await test.db.fixRun.update({
      where: { id: next.id },
      data: { branch: null, buildsOnId: run.id },
    })
    await cleanBranches(test.db, after(7))
    expect(there()).toBe(true)
    await test.db.fixRun.update({
      where: { id: next.id },
      data: { state: "cancelled", buildsOnId: null },
    })
    await cleanBranches(test.db, after(14))
    expect(there()).toBe(false)
  })

  it("is tried again after a refusal, and left alone after a month", async () => {
    const run = await fixed()
    fakes.forge.refuseDelete = true
    await cleanBranches(test.db, start)
    expect((await read(run.id)).branchSettled).toBe(false)
    await cleanBranches(test.db, after(31 * 24))
    expect((await read(run.id)).branchSettled).toBe(true)
  })

  it("is not touched while a person has the pull request", async () => {
    await fixed({}, { state: "pr_for_human" })
    expect(await cleanBranches(test.db, start)).toBe(0)
    expect(fakes.forge.calls).toEqual([])
  })
})
