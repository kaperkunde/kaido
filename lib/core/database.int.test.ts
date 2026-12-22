import { afterAll, describe, expect, it } from "vitest"

import { getDb } from "@/lib/db"

import { kaidoJobs } from "./jobs"
import { getMigrationProblem, hasVectorExtension } from "./migrations"
import { toVectorLiteral } from "./vectors"

// Against a real, migrated Postgres with pgvector (DATABASE_URL).

describe("a real database", () => {
  const db = getDb()
  afterAll(() => db.$disconnect())

  it("is migrated and has pgvector", async () => {
    expect(await getMigrationProblem(db)).toBeNull()
    expect(await hasVectorExtension(db)).toBe(true)
  })

  it("measures cosine distance", async () => {
    const a = toVectorLiteral([1, 0])
    const b = toVectorLiteral([0, 1])
    const [row] = await db.$queryRaw<{ distance: number }[]>`
      SELECT ${a}::vector <=> ${b}::vector AS distance`
    expect(row?.distance).toBeCloseTo(1)
  })

  it("queues and claims a job", async () => {
    const jobs = kaidoJobs(db)
    const scope = `int_${Date.now()}`
    await jobs.enqueue({ scope, reason: "test" })
    const claimed = await jobs.claim(30)
    expect(claimed?.scope).toBe(scope)
    await jobs.finish(claimed!.id, { status: "done", wrote: false })
    await db.$executeRawUnsafe(
      "DELETE FROM queue.jobs WHERE scope_id = $1",
      scope,
    )
  })
})
