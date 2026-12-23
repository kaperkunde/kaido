import type { EmbeddingsProvider } from "@/lib/core/contracts/embeddings"
import type { DbTx } from "@/lib/db"
import { MAX_EMBEDDING_DIMENSIONS } from "@/lib/env"

/** pgvector through raw SQL: Prisma has no vector type. */

export function toVectorLiteral(vector: Float32Array | number[]): string {
  if (vector.length > MAX_EMBEDDING_DIMENSIONS) {
    throw new Error(`A vector of ${vector.length} dimensions does not fit`)
  }
  const padded = new Array<number>(MAX_EMBEDDING_DIMENSIONS).fill(0)
  for (let i = 0; i < vector.length; i++) padded[i] = vector[i] as number
  return `[${padded.join(",")}]`
}

/** What InstallSettings remembers, to spot vectors of another model. */
export function embeddingFingerprint(
  provider: Pick<EmbeddingsProvider, "name" | "model" | "dimensions">,
): string {
  return `${provider.name}:${provider.model}:${provider.dimensions}`
}

type Stamp = Pick<EmbeddingsProvider, "name" | "model" | "dimensions">

export async function setReportEmbedding(
  db: DbTx,
  reportId: string,
  vector: Float32Array,
  provider: Stamp,
): Promise<void> {
  await db.$executeRaw`
    UPDATE "Report"
    SET "embedding" = ${toVectorLiteral(vector)}::vector,
        "embeddingModel" = ${`${provider.name}:${provider.model}`},
        "embeddingDims" = ${provider.dimensions}::integer,
        "needsEmbedding" = false
    WHERE "id" = ${reportId}`
}

export async function setIssueEmbedding(
  db: DbTx,
  issueId: string,
  vector: Float32Array,
  provider: Stamp,
): Promise<void> {
  await db.$executeRaw`
    UPDATE "Issue"
    SET "embedding" = ${toVectorLiteral(vector)}::vector,
        "embeddingModel" = ${`${provider.name}:${provider.model}`},
        "embeddingDims" = ${provider.dimensions}::integer
    WHERE "id" = ${issueId}`
}

/**
 * Gives a report the vector of one with the same text. Where that one has
 * none, this one stays marked as needing one.
 */
export async function copyReportEmbedding(
  db: DbTx,
  fromId: string,
  toId: string,
): Promise<void> {
  await db.$executeRaw`
    UPDATE "Report" AS r
    SET "embedding" = source."embedding",
        "embeddingModel" = source."embeddingModel",
        "embeddingDims" = source."embeddingDims",
        "needsEmbedding" = false
    FROM "Report" AS source
    WHERE r."id" = ${toId} AND source."id" = ${fromId}
      AND source."embedding" IS NOT NULL`
}
