import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { createTestDb, type TestDb } from "@/test/db"
import { makeRepo } from "@/test/factories"

import { addMessage, MESSAGE_MAX, saidBefore } from "./messages"

/** What a later run reads of what was said. */

describe("what was said before", () => {
  let test: TestDb
  beforeAll(async () => {
    test = await createTestDb()
  })
  afterAll(() => test.close())

  it("has the person's words whole, whatever others wrote after them", async () => {
    const { orgId, id: repoId } = await makeRepo(test.db)
    const about = { orgId, pull: { repoId, number: 40 } }
    let at = Date.now()
    const add = (from: "person" | "forge", body: string) =>
      addMessage(test.db, about, { from, body, now: new Date(at++) })
    const asked = `${"Make it blue. ".repeat(280)}And the last word.`
    expect(asked.length).toBeGreaterThan(MESSAGE_MAX - 200)
    await add("person", asked)
    for (let i = 0; i < 45; i++) await add("forge", `${i} ${"x".repeat(3000)}`)
    const said = (await saidBefore(test.db, about, { persons: true }))!
    expect(said).toContain(asked)
    // The newest of the others that still fit, after it.
    expect(said.indexOf("44 xxx")).toBeGreaterThan(said.indexOf(asked))
    expect(said).not.toContain("0 xxx".padStart(6))
    expect(said.length).toBeLessThan(8500)
  })
})
