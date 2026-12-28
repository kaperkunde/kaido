import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import type { ForgeCheckRun } from "@/lib/core/contracts/forge"
import { SETUP } from "@/lib/strings/fix"
import { createTestDb, type TestDb } from "@/test/db"
import { makeApp, makeRepo } from "@/test/factories"
import { resetOverrides, useFakes } from "@/test/fakes"

import { limitFrom, suggestCheckLimit } from "./check-limit"

/** A limit for checks from how long they took before. */

const took = (
  minutes: number,
  more: Partial<ForgeCheckRun> = {},
): ForgeCheckRun => ({
  name: `${minutes} minutes`,
  state: "passed",
  url: null,
  startedAt: new Date(0),
  finishedAt: new Date(minutes * 60_000),
  ...more,
})

describe("a suggested limit", () => {
  it("is twice the slowest check that passed, 60 at least", () => {
    expect(limitFrom([took(5), took(40), took(12)])).toEqual({
      minutes: 90,
      slowest: { name: "40 minutes", minutes: 40 },
    })
    expect(limitFrom([took(5)])?.minutes).toBe(60)
    expect(limitFrom([took(2000)])?.minutes).toBe(1440)
  })

  it("leaves out what failed, was skipped or has no times", () => {
    expect(
      limitFrom([
        took(90, { state: "failed" }),
        took(90, { skipped: true }),
        took(90, { startedAt: undefined }),
      ]),
    ).toBeNull()
  })
})

describe("the commits it is read from", () => {
  let test: TestDb
  let fakes: ReturnType<typeof useFakes>
  beforeAll(async () => {
    test = await createTestDb()
  })
  afterAll(() => test.close())
  beforeEach(() => {
    resetOverrides()
    fakes = useFakes()
  })

  it("are those of batches and of the repository's branches", async () => {
    const app = await makeApp(test.db)
    const repo = await makeRepo(test.db, { appId: app.id })
    const at = { orgId: app.orgId, repoId: repo.id }
    fakes.forge.checks.set("main", [])
    expect(await suggestCheckLimit(test.db, at)).toMatchObject({
      ok: false,
      message: SETUP.noTimes,
    })
    fakes.forge.checks.set("main", [took(20)])
    expect(await suggestCheckLimit(test.db, at)).toMatchObject({ minutes: 60 })
    await test.db.mergeBatch.create({
      data: {
        repoId: repo.id,
        base: "main",
        state: "landed",
        branch: "kaido-batch/main",
        sha: "tested",
      },
    })
    fakes.forge.checks.set("tested", [took(70)])
    expect(await suggestCheckLimit(test.db, at)).toMatchObject({ minutes: 150 })
    expect(
      await suggestCheckLimit(test.db, { ...at, orgId: "another" }),
    ).toMatchObject({ ok: false, code: "NOT_FOUND" })
  })
})
