import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { EmbeddingsProvider } from "@/lib/core/contracts/embeddings"
import {
  embeddingFingerprint,
  setIssueEmbedding,
  setReportEmbedding,
} from "@/lib/core/vectors"
import type { Db } from "@/lib/db"

import { getEmbeddings } from "./index"
import { embeddingInput } from "./safe"

/**
 * Brings stored vectors up to the current model, a batch at a time, so it can
 * stop anywhere and be run again. Vectors of another model are never matched
 * against (lib/core/intake/match.ts).
 */

type Row = { id: string; text: string }

async function staleReports(
  db: Db,
  provider: EmbeddingsProvider,
  limit: number,
) {
  const model = `${provider.name}:${provider.model}`
  const rows = await db.$queryRaw<(Row & { total: number })[]>`
    SELECT "id", "text", count(*) OVER ()::integer AS total
    FROM "Report"
    WHERE "kind" = 'report' AND "issueId" IS NOT NULL
      AND ("embedding" IS NULL
        OR "embeddingModel" IS DISTINCT FROM ${model}
        OR "embeddingDims" IS DISTINCT FROM ${provider.dimensions}::integer)
    ORDER BY "createdAt", "id"
    LIMIT ${Math.max(1, limit)}::integer`
  return { rows: rows.slice(0, limit), total: rows[0]?.total ?? 0 }
}

/** An issue is compared by its first report. */
async function staleIssues(
  db: Db,
  provider: EmbeddingsProvider,
  limit: number,
) {
  const model = `${provider.name}:${provider.model}`
  const rows = await db.$queryRaw<(Row & { total: number })[]>`
    SELECT i."id", first."text", count(*) OVER ()::integer AS total
    FROM "Issue" i
    JOIN LATERAL (
      SELECT r."text" FROM "Report" r
      WHERE r."issueId" = i."id" AND r."kind" = 'report'
      ORDER BY r."createdAt", r."id"
      LIMIT 1
    ) first ON true
    WHERE i."embedding" IS NULL
      OR i."embeddingModel" IS DISTINCT FROM ${model}
      OR i."embeddingDims" IS DISTINCT FROM ${provider.dimensions}::integer
    ORDER BY i."createdAt", i."id"
    LIMIT ${Math.max(1, limit)}::integer`
  return { rows: rows.slice(0, limit), total: rows[0]?.total ?? 0 }
}

export type EmbeddingsStatus = {
  provider: string
  model: string
  dimensions: number
  staleReports: number
  staleIssues: number
}

export async function embeddingsStatus(
  db: Db,
  provider: EmbeddingsProvider = getEmbeddings(),
): Promise<EmbeddingsStatus> {
  return {
    provider: provider.name,
    model: provider.model,
    dimensions: provider.dimensions,
    staleReports: (await staleReports(db, provider, 0)).total,
    staleIssues: (await staleIssues(db, provider, 0)).total,
  }
}

export async function reembedBatch(
  db: Db,
  { limit = 100 }: { limit?: number } = {},
): Promise<Result<{ done: number; remaining: number }>> {
  const provider = getEmbeddings()
  const reports = await staleReports(db, provider, limit)
  const issues = await staleIssues(db, provider, limit - reports.rows.length)
  const rows = [...reports.rows, ...issues.rows]
  if (rows.length > 0) {
    const result = await provider.embed(
      rows.map((row) => embeddingInput(row.text)),
      { inputType: "document" },
    )
    if (!result.ok) return fail("UNAVAILABLE", result.message)
    for (const [index, row] of rows.entries()) {
      const vector = result.embeddings[index]
      if (!vector) continue
      const set =
        index < reports.rows.length ? setReportEmbedding : setIssueEmbedding
      await set(db, row.id, vector, provider)
    }
  }
  const remaining = reports.total + issues.total - rows.length
  if (remaining === 0) {
    const fingerprint = embeddingFingerprint(provider)
    await db.installSettings.upsert({
      where: { id: "install" },
      create: { embeddingFingerprint: fingerprint },
      update: { embeddingFingerprint: fingerprint },
    })
  }
  return ok({ done: rows.length, remaining })
}
