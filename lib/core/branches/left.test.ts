import { fail } from "@kaperkunde/next-kit"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { LEFT_BRANCHES } from "@/lib/strings/branches"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApp, makeFixRun, makeIssue, makeRepo } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import {
  keepBranch,
  listLeftBranches,
  openForBranch,
  readLeftBranches,
} from "./left"

let test: TestDb
let fakes: ReturnType<typeof useFakes>
let repo: Awaited<ReturnType<typeof makeRepo>>
let appId: string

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
  appId = (await makeApp(test.db)).id
  repo = await makeRepo(test.db, { appId })
})

const at = (name: string) => `${repo.fullName}:${name}`
const push = (name: string, facts = {}) => {
  fakes.forge.branches.add(at(name))
  fakes.forge.branchFacts.set(at(name), facts)
}
const list = async (kept = false) =>
  (await listLeftBranches(test.db, repo.orgId, { kept })).repositories.flatMap(
    ({ branches }) => branches,
  )
const names = async () => (await list()).map(({ name }) => name).sort()
const choice = async () => {
  const [row] = await list()
  return { orgId: repo.orgId, id: row!.id, head: row!.head, now: start }
}

describe("branches that sessions left", () => {
  it("lists those of sessions with work that no pull request has", async () => {
    for (const name of ["claude/a", "codex/b", "work", "topic", "main"]) {
      push(name)
    }
    push("claude/has-one", { inPull: true })
    push("claude/new", { committedAt: after(-2) })
    push("claude/merged")
    fakes.forge.commits.set(`${repo.fullName}:main...sha:claude/merged`, [])
    await readLeftBranches(test.db, start)
    expect(await names()).toEqual(["claude/a", "codex/b", "work"])
    expect(fakes.forge.calls.map(({ method }) => method)).not.toContain(
      "deleteBranch",
    )
  })

  it("leaves out what a fix is at, and a test that waits for its fix", async () => {
    const issue = await makeIssue(test.db, { appId })
    const ids = { issueId: issue.id, repoId: repo.id }
    await makeFixRun(test.db, {
      ...ids,
      state: "paused",
      branch: "claude/at-work",
    })
    await makeFixRun(test.db, {
      ...ids,
      state: "reproduced",
      testBranch: "claude/test",
    })
    await makeFixRun(test.db, {
      ...ids,
      state: "failed",
      branch: "claude/failed",
    })
    for (const name of ["at-work", "test", "failed"]) push(`claude/${name}`)
    await readLeftBranches(test.db, start)
    expect(await list()).toMatchObject([
      { name: "claude/failed", issueNumber: issue.number },
    ])
  })

  it("drops one that is gone or has a pull request, at the next read", async () => {
    push("claude/a")
    push("claude/b")
    await readLeftBranches(test.db, start)
    fakes.forge.branches.delete(at("claude/a"))
    push("claude/b", { inPull: true })
    expect(await readLeftBranches(test.db, after(1))).toBe(0)
    expect(await names()).toEqual(["claude/a", "claude/b"])
    await readLeftBranches(test.db, after(7))
    expect(await names()).toEqual([])
  })

  it("keeps the list while the forge does not answer, and says so", async () => {
    push("claude/a")
    await readLeftBranches(test.db, start)
    fakes.forge.listBranches = async () => fail("UNAVAILABLE", "No answer.")
    await readLeftBranches(test.db, after(7))
    const { repositories } = await listLeftBranches(test.db, repo.orgId, {
      kept: false,
    })
    expect(repositories).toMatchObject([
      { error: "No answer.", branches: [{ name: "claude/a" }] },
    ])
  })

  it("is off the list once a person leaves it, until the next push", async () => {
    push("claude/a")
    await readLeftBranches(test.db, start)
    const picked = await choice()
    expect(
      await keepBranch(test.db, { ...picked, head: "older", by: "Kim" }),
    ).toMatchObject({ ok: false, code: "CONFLICT" })
    expect((await keepBranch(test.db, { ...picked, by: "Kim" })).ok).toBe(true)
    await readLeftBranches(test.db, after(7))
    expect(await names()).toEqual([])
    expect(await list(true)).toMatchObject([{ keptBy: "Kim" }])
    fakes.forge.heads.set(at("claude/a"), "newer")
    await readLeftBranches(test.db, after(14))
    expect(await list()).toMatchObject([{ head: "newer", keptBy: null }])
  })

  it("opens a pull request for one, at the commit that was seen", async () => {
    push("claude/a", { headline: "Sort the list" })
    await readLeftBranches(test.db, start)
    const picked = await choice()
    fakes.forge.heads.set(at("claude/a"), "newer")
    expect(await openForBranch(test.db, picked)).toMatchObject({
      ok: false,
      message: LEFT_BRANCHES.changed,
    })
    fakes.forge.heads.delete(at("claude/a"))
    expect(await openForBranch(test.db, picked)).toMatchObject({
      ok: true,
      repoId: repo.id,
      number: 1,
    })
    expect(fakes.forge.pullRequests).toMatchObject([
      { head: "claude/a", base: "main", title: "Sort the list" },
    ])
    expect(await names()).toEqual([])
  })

  it("is another organization's for nobody else", async () => {
    push("claude/a")
    await readLeftBranches(test.db, start)
    const picked = { ...(await choice()), orgId: "other" }
    expect(await openForBranch(test.db, picked)).toMatchObject({ ok: false })
    expect(await keepBranch(test.db, { ...picked, by: "Kim" })).toMatchObject({
      ok: false,
    })
    expect(fakes.forge.pullRequests).toEqual([])
  })
})
