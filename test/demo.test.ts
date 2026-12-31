import { afterAll, beforeAll, expect, it } from "vitest"

import { createAuth } from "@/lib/core/auth"
import { listOpenPulls } from "@/lib/core/pulls/list"
import { issueStates } from "@/lib/core/state/read"

import { createTestDb, type TestDb } from "./db"
import { seedDemo, signInDemo } from "./demo"

let test: TestDb
beforeAll(async () => {
  test = await createTestDb()
  await seedDemo(test.db)
})
afterAll(() => test.close())

it("has an issue in each state that the screens show, and pull requests", async () => {
  const org = await test.db.organization.findFirstOrThrow()
  const states = await issueStates(test.db, org.id, {})
  expect(new Set([...states.values()].map(({ state }) => state))).toEqual(
    new Set(["triage", "needs_you", "waiting", "fixing", "done"]),
  )
  expect((await listOpenPulls(test.db, org.id, {})).all).toHaveLength(2)
})

it("signs its admin in", async () => {
  const cookies = await signInDemo(test.db)
  const cookie = cookies.map(({ name, value }) => `${name}=${value}`).join("; ")
  const session = await createAuth(test.db).api.getSession({
    headers: new Headers({ cookie }),
  })
  expect(session?.user.name).toBe("Ada Admin")
})

it("leaves a database with an admin alone", async () => {
  await expect(seedDemo(test.db)).rejects.toThrow("empty database")
})
