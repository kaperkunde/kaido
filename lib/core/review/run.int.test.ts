import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { getDb } from "@/lib/db"
import { useLlmEnv } from "@/test/fakes"

import { startReviewRun } from "./run"

// Two connections at once, which PGlite cannot do.

describe("two containers that start a review at once", () => {
  const db = getDb()
  let restore: () => void
  beforeAll(() => {
    restore = useLlmEnv("http://127.0.0.1:1/v1")
  })
  afterAll(async () => {
    restore()
    await db.$disconnect()
  })

  it("begin one run", async () => {
    const org = await db.organization.create({
      data: { slug: `int-${Date.now()}`, name: "Int" },
    })
    try {
      let second: ReturnType<typeof startReviewRun> | undefined
      // The other container is about to write its run down.
      await db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`review:${org.id}`}, 0))`
        second = startReviewRun(db, { orgId: org.id, trigger: "manual" })
        await new Promise((resolve) => setTimeout(resolve, 300))
        await tx.reviewRun.create({
          data: { orgId: org.id, trigger: "schedule", aliveAt: new Date() },
        })
      })
      expect(await second).toMatchObject({ ok: false, code: "CONFLICT" })
      expect(await db.reviewRun.count({ where: { orgId: org.id } })).toBe(1)
    } finally {
      await db.organization.delete({ where: { id: org.id } })
    }
  })
})
