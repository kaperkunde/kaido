import type { FakeLlm } from "@kaperkunde/ai/testing"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import { actions as forgeActions } from "@/lib/core/actions/forge"
import { executeAction, type ActionCtx } from "@/lib/core/contracts/action"
import type { ForgeIssue } from "@/lib/core/contracts/forge"
import { runJobs } from "@/lib/core/runner"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeApp, makeOrg, makeRepo } from "@/test/factories"
import {
  createFakeLlm,
  resetOverrides,
  useFakes,
  useLlmEnv,
} from "@/test/fakes"

import { syncRepo } from "./sync"
import { tick } from "./tick"

/** The first import: every open issue of a repository an app starts to use. */

let test: TestDb
let llm: FakeLlm
let restore: () => void
let fakes: ReturnType<typeof useFakes>

beforeAll(async () => {
  test = await createTestDb()
  llm = await createFakeLlm()
  restore = useLlmEnv(llm.baseURL)
})
afterAll(async () => {
  restore()
  await llm.close()
  await test.close()
})
beforeEach(async () => {
  fakes = useFakes()
  // Each test has its own repository; the others are out of its way.
  await test.db.repo.deleteMany()
  await test.pg.exec("DELETE FROM queue.jobs")
})
afterEach(resetOverrides)

const later = (minutes: number) => new Date(Date.now() + minutes * 60_000)
const lastYear = new Date("2025-12-01T00:00:00Z")

function old(number: number, extra: Partial<ForgeIssue> = {}): ForgeIssue {
  return {
    number,
    title: `Problem ${number}`,
    body: `Something else is wrong, case ${number}`,
    state: "open",
    url: `https://forge.example/i/${number}`,
    author: `user${number}`,
    isBot: false,
    labels: [],
    createdAt: lastYear,
    updatedAt: lastYear,
    ...extra,
  }
}

const many = (count: number) =>
  Array.from({ length: count }, (_, i) => old(i + 1))

async function setUp(issues: ForgeIssue[]) {
  const org = await makeOrg(test.db)
  const app = await makeApp(test.db, { orgId: org.id, name: "Web shop" })
  // As a repository linked before the first import existed.
  const made = await makeRepo(test.db, { appId: app.id })
  fakes.forge.issues.set(made.fullName, issues)
  const admin = await makeAdmin(test.db)
  const ctx: ActionCtx = {
    db: test.db,
    admin,
    orgId: org.id,
    now: new Date(),
  }
  const run = (name: string, input: unknown) =>
    executeAction(
      forgeActions.find((action) => action.name === name)!,
      ctx,
      input,
    ) as Promise<Record<string, unknown>>
  const repo = () =>
    test.db.repo.findUniqueOrThrow({
      where: { id: made.id },
      include: { connection: { select: { provider: true } } },
    })
  const shown = async () => {
    const listed = await run("list_repositories", {})
    return (listed.repositories as Record<string, unknown>[])[0]!
  }
  const numbers = async () =>
    (
      await test.db.issue.findMany({
        where: { orgId: org.id },
        orderBy: { forgeNumber: "asc" },
      })
    ).map((issue) => issue.forgeNumber)
  return { org, app, id: made.id, repo, run, shown, numbers }
}

/** Nothing told anyone, posted anything or started any work. */
async function expectQuiet() {
  expect(fakes.mail).toEqual([])
  expect(
    fakes.forge.calls.filter((call) => call.method !== "listIssues"),
  ).toEqual([])
  expect(await test.db.notification.count()).toBe(0)
  expect(await test.db.reviewRun.count()).toBe(0)
  expect(await test.db.fixRun.count()).toBe(0)
}

describe("the first import", () => {
  it("brings in every open issue of a repository linked before", async () => {
    const at = await setUp([...many(105), old(200, { state: "closed" })])
    expect(await at.shown()).toMatchObject({
      importing: true,
      importError: null,
    })
    await tick(test.db, later(0))

    expect(await at.numbers()).toEqual(many(105).map((issue) => issue.number))
    expect(await at.shown()).toMatchObject({ importing: false })
    expect((await at.repo()).importedAt).not.toBeNull()
    await expectQuiet()

    // Again, by the tick or by hand: no duplicates.
    await test.db.repo.update({
      where: { id: at.id },
      data: { importedAt: null },
    })
    await tick(test.db, later(1))
    await syncRepo(test.db, await at.repo(), later(2))
    expect(await test.db.issue.count({ where: { orgId: at.org.id } })).toBe(105)
    expect(await test.db.report.count({ where: { repoId: at.id } })).toBe(105)
  }, 120_000)

  it("starts when an app starts to use the repository", async () => {
    const at = await setUp([old(1), old(2)])
    await test.db.repo.update({
      where: { id: at.id },
      data: { importedAt: new Date() },
    })
    await at.run("unlink_repository", { app: at.app.id, repositoryId: at.id })
    await at.run("link_repository", { app: at.app.id, repositoryId: at.id })
    // Linking itself only asks for it.
    expect(await at.numbers()).toEqual([])
    expect(await at.shown()).toMatchObject({ importing: true })
    await runJobs(test.db, later(0))
    expect(await at.numbers()).toEqual([1, 2])
  })

  it("starts when pulling in issues is turned on", async () => {
    const at = await setUp([old(1), old(2)])
    await at.run("set_forge_sync", { repositoryId: at.id, pullIssues: false })
    await tick(test.db, later(0))
    expect(await at.numbers()).toEqual([])
    expect(await at.shown()).toMatchObject({ importing: false })

    await at.run("set_forge_sync", { repositoryId: at.id, pullIssues: true })
    await runJobs(test.db, later(1))
    expect(await at.numbers()).toEqual([1, 2])
  })

  it("says what failed, and is tried again", async () => {
    const at = await setUp([old(1)])
    const listIssues = fakes.forge.listIssues
    fakes.forge.listIssues = async () => ({
      ok: false,
      code: "RATE_LIMITED",
      message: "GitHub is rate limiting. Try again later.",
    })
    await tick(test.db, later(0))
    expect(await at.shown()).toMatchObject({
      importing: false,
      importError:
        "Pulling in issues failed. GitHub is rate limiting. Try again later.",
    })
    expect((await at.repo()).importedAt).toBeNull()

    fakes.forge.listIssues = listIssues
    await tick(test.db, later(10))
    expect(await at.numbers()).toEqual([1])
    expect(await at.shown()).toMatchObject({
      importing: false,
      importError: null,
    })
  })

  it("is resumed after being interrupted", async () => {
    const third = old(3)
    let broken = true
    Object.defineProperty(third, "title", {
      get() {
        if (broken) throw new Error("the process stopped here")
        return "Problem 3"
      },
    })
    const at = await setUp([old(1), old(2), third, old(4)])
    await tick(test.db, later(0))
    expect(await at.numbers()).toEqual([1, 2])
    expect((await at.repo()).importedAt).toBeNull()

    broken = false
    await tick(test.db, later(10))
    expect(await at.numbers()).toEqual([1, 2, 3, 4])
    expect((await at.repo()).importedAt).not.toBeNull()
  })

  it("lets the reviewer choose among apps, quietly", async () => {
    const same = { title: "Same", body: "words", author: "sam" }
    const at = await setUp([old(1, same), old(2, same), old(3)])
    const phone = await makeApp(test.db, { orgId: at.org.id, name: "Phone" })
    await test.db.appRepo.create({ data: { appId: phone.id, repoId: at.id } })
    let asked = 0
    llm.setScript(() => {
      asked++
      return {
        calls: [
          {
            name: "choose_app",
            args: { appId: phone.id, sure: true, reason: "A phone." },
          },
        ],
      }
    })
    await tick(test.db, later(0))
    await runJobs(test.db, later(1))

    expect(asked).toBe(3)
    const issues = await test.db.issue.findMany({
      where: { orgId: at.org.id },
    })
    // The two alike became one.
    expect(issues).toHaveLength(2)
    expect(
      issues.every((issue) => issue.appId === phone.id && !issue.appRouting),
    ).toBe(true)
    await expectQuiet()
  })
})
