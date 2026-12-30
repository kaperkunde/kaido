import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"

import { CI } from "@/lib/core/fix/states"
import type { Prisma } from "@/lib/generated/prisma/client"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApp, makeFixRun, makeIssue, makeRepo } from "@/test/factories"

import { cardOfIssue } from "./read"

/** What a card says that its fix waits for, and what comes then. */

let test: TestDb
beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
beforeEach(async () => {
  await test.db.organization.deleteMany()
})

type Run = Partial<Prisma.FixRunUncheckedCreateInput>

/** The first run's card, in a repository that has these runs. */
async function said(places: number, run: Run, ...others: Run[]) {
  const app = await makeApp(test.db, { name: "Shop" })
  const repo = await makeRepo(test.db, {
    appId: app.id,
    fullName: "acme/shop",
    parallelFixes: places,
    fixingEnabled: true,
  })
  const add = async (data: Run) => {
    const issue = await makeIssue(test.db, {
      appId: app.id,
      status: "fix_running",
      publicSummary: "Exports are empty.",
      fixerSince: new Date(),
    })
    await makeFixRun(test.db, { ...data, issueId: issue.id, repoId: repo.id })
    return issue.number
  }
  const number = await add(run)
  for (const other of others) await add(other)
  const card = await cardOfIssue(test.db, app.orgId, number)
  const { title, says } = card!.state
  return [`${title} · ${says}`, card!.summary]
}

const BUILT = {
  state: "waiting_ci",
  strategy: "merge_dev",
  targetBranch: "dev",
  prNumber: 7,
} as const
const WORKS = { state: "session_running" } as const
const MACHINE = { ...BUILT, ciState: CI.queued }

it("waits for CI, and for a machine there", async () => {
  expect(await said(3, MACHINE)).toEqual([
    "Waiting · for CI: a free machine to run its checks",
    "Exports are empty. The fix is built. Once its checks pass, it merges into dev.",
  ])
  expect(await said(3, { ...BUILT, ciState: CI.pending })).toEqual([
    "Fixing · CI runs its checks",
    "Exports are empty. The fix is built. Once its checks pass, it merges into dev.",
  ])
})

it("says that the limit of fixes at once is reached, only while it is", async () => {
  const full =
    "Waiting · for a free fixer slot: shop is at its limit of 2 at once"
  expect(await said(2, { state: "queued" }, WORKS, WORKS)).toEqual([
    full,
    "Exports are empty. The fixer starts on it once another one makes room.",
  ])
  const [free] = await said(2, { state: "queued" }, WORKS, MACHINE)
  expect(free).toBe("Fixing · in line")
  // More wait for a machine than there are places: those hold one each.
  const many = [MACHINE, MACHINE, MACHINE]
  expect((await said(2, { state: "queued" }, WORKS, ...many))[0]).toBe(full)
})

it("says what stops a fix from starting", async () => {
  const blockedOn = "Every session provider is turned off."
  expect(await said(2, { state: "queued", blockedOn })).toEqual([
    "Waiting · it cannot start yet",
    `Exports are empty. ${blockedOn} Kaido keeps trying.`,
  ])
})

it("says what outside the code it waits for", async () => {
  const outsideNote = "The registry is down"
  expect(await said(2, { state: "waiting_outside", outsideNote })).toEqual([
    "Waiting · for something outside the code",
    "Exports are empty. It waits for: The registry is down. Kaido watches its checks and goes on by itself.",
  ])
})

it("tells a wait for a pull request from a full queue", async () => {
  const waits = { state: "queued", waitingForPull: 40, sessionId: "s" } as const
  expect(await said(1, waits, WORKS)).toEqual([
    "Waiting · for shop PR 40",
    "Exports are empty. Then the fixer goes on with it by itself.",
  ])
})
