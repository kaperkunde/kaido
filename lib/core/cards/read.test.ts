import { afterAll, beforeAll, expect, it } from "vitest"

import { createTestDb, type TestDb } from "@/test/db"
import { makeApp, makeIssue, makeOrg } from "@/test/factories"

import { issueCards } from "./read"

let test: TestDb
beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())

it("gives a card for each issue of a list, in its order", async () => {
  const org = await makeOrg(test.db)
  const app = await makeApp(test.db, { orgId: org.id })
  const issues = []
  for (const status of ["new", "closed", "waiting_reporter"] as const) {
    issues.push(await makeIssue(test.db, { appId: app.id, status }))
  }
  const [fresh, closed, waiting] = issues.map(({ number }) => number)

  const cards = await issueCards(test.db, org.id, [
    waiting!,
    fresh!,
    closed!,
    99,
  ])
  expect(cards.map(({ state }) => state.state)).toEqual([
    "waiting",
    "triage",
    "done",
  ])
  expect(await issueCards(test.db, org.id, [])).toEqual([])
})
