import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { getMigrationProblem, hasVectorExtension } from "@/lib/core/migrations"
import { setReportEmbedding, toVectorLiteral } from "@/lib/core/vectors"
import { createFakeEmbeddings } from "@/lib/core/embeddings/fake"

import { createTestDb, migrationSql, type TestDb } from "./db"
import { makeIssue, makeReport } from "./factories"

// Proof (c): pgvector through Prisma raw queries.

describe("the test database", () => {
  let test: TestDb
  beforeAll(async () => {
    test = await createTestDb()
  })
  afterAll(() => test.close())

  it("orders reports by cosine distance", async () => {
    const issue = await makeIssue(test.db)
    const fake = createFakeEmbeddings()
    fake.setSimilarity("sync is broken", "sync fails", 0.85)
    const texts = ["sync is broken", "sync fails", "dark mode please"]
    const embedded = await fake.embed(texts)
    if (!embedded.ok) throw new Error(embedded.message)
    for (const [i, text] of texts.slice(1).entries()) {
      const report = await makeReport(test.db, { issueId: issue.id, text })
      await setReportEmbedding(
        test.db,
        report.id,
        embedded.embeddings[i + 1]!,
        fake,
      )
    }

    const query = toVectorLiteral(embedded.embeddings[0]!)
    const rows = await test.db.$queryRaw<
      { text: string; similarity: number }[]
    >`
      SELECT "text", 1 - ("embedding" <=> ${query}::vector) AS "similarity"
      FROM "Report" WHERE "embedding" IS NOT NULL
      ORDER BY "embedding" <=> ${query}::vector`

    expect(rows.map((row) => row.text)).toEqual(texts.slice(1))
    expect(rows[0]!.similarity).toBeCloseTo(0.85, 4)
    expect(Math.abs(rows[1]!.similarity)).toBeLessThan(0.2)
  })

  it("pads shorter vectors and refuses longer ones", () => {
    expect(toVectorLiteral([1, 0]).split(",")).toHaveLength(1024)
    expect(() => toVectorLiteral(new Array(1025).fill(0))).toThrow()
  })

  it("has the extension and the HNSW indexes", async () => {
    expect(await hasVectorExtension(test.db)).toBe(true)
    const rows = await test.db.$queryRaw<{ indexname: string }[]>`
      SELECT indexname FROM pg_indexes WHERE indexname LIKE '%_embedding_idx'
      ORDER BY indexname`
    expect(rows.map((row) => row.indexname)).toEqual([
      "Issue_embedding_idx",
      "Report_embedding_idx",
    ])
  })

  // `prisma migrate dev` wants to drop indexes it cannot express.
  it("has no migration that drops them", async () => {
    for (const { sql } of await migrationSql()) {
      expect(sql).not.toMatch(/DROP INDEX "(Issue|Report)_embedding_idx"/)
    }
  })

  it("shares nothing with the next one", async () => {
    await makeIssue(test.db)
    const other = await createTestDb()
    expect(await other.db.issue.count()).toBe(0)
    await other.close()
  })

  it("says which migrations are missing", async () => {
    expect(await getMigrationProblem(test.db)).toMatch(/not applied/)
  })
})
