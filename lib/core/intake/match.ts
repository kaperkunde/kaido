import type { EmbeddingsProvider } from "@/lib/core/contracts/embeddings"
import { toVectorLiteral } from "@/lib/core/vectors"
import type { DbTx } from "@/lib/db"

/** A closed issue still collects copies this long. */
export const RECENTLY_CLOSED_DAYS = 30

export type Match = { issueId: string; similarity: number }

/**
 * The app's nearest open or recently closed issue, among vectors of the same
 * model. A match that is itself a duplicate answers with the original. Never a
 * confidential one: whoever joins an issue gets its news.
 */
export async function nearestIssue(
  db: DbTx,
  {
    appId,
    vector,
    provider,
    now,
  }: {
    appId: string
    vector: Float32Array
    provider: Pick<EmbeddingsProvider, "name" | "model" | "dimensions">
    now: Date
  },
): Promise<Match | null> {
  const literal = toVectorLiteral(vector)
  const cutoff = new Date(now.getTime() - RECENTLY_CLOSED_DAYS * 86_400_000)
  // "+ 0" keeps the HNSW index out: it filters after searching, so an app
  // with few of the install's issues could be answered with none.
  const [row] = await db.$queryRaw<{ id: string; similarity: number }[]>`
    SELECT COALESCE(original."id", i."id") AS id,
      (1 - (i."embedding" <=> ${literal}::vector))::float8 AS similarity
    FROM "Issue" i
    LEFT JOIN "Issue" original
      ON original."id" = i."duplicateOfId" AND original."appId" = i."appId"
    WHERE i."appId" = ${appId}
      AND NOT i."appUndecided"
      AND NOT i."mainBranch"
      AND NOT i."outage"
      AND NOT COALESCE(original."confidential", i."confidential")
      AND i."embedding" IS NOT NULL
      AND i."embeddingModel" = ${`${provider.name}:${provider.model}`}
      AND i."embeddingDims" = ${provider.dimensions}::integer
      AND (i."status" <> 'closed' OR i."closedAt" > ${cutoff.toISOString()}::timestamp
        OR original."id" IS NOT NULL)
    ORDER BY (i."embedding" <=> ${literal}::vector) + 0, i."number"
    LIMIT 1`
  if (!row) return null
  return { issueId: row.id, similarity: Number(row.similarity) }
}
