import { embeddingFingerprint } from "@/lib/core/vectors"
import type { Db } from "@/lib/db"

import { getEmbeddings } from "./index"
import type { EmbeddingsProvider } from "@/lib/core/contracts/embeddings"

/** Longer texts are cut before embedding; the report keeps all of it. */
const MAX_EMBEDDED_CHARS = 8_000
const WAIT_MS = 10_000

export type Embedded = { vector: Float32Array; provider: EmbeddingsProvider }

export const embeddingInput = (text: string) =>
  text.slice(0, MAX_EMBEDDED_CHARS)

/**
 * One text's vector, or null: an outage or a bad setting never stops a report
 * from being stored. The log names the failure, never the text.
 */
export async function embedSafely(text: string): Promise<Embedded | null> {
  try {
    const provider = getEmbeddings()
    const result = await provider.embed([embeddingInput(text)], {
      inputType: "document",
      deadline: Date.now() + WAIT_MS,
      signal: AbortSignal.timeout(WAIT_MS),
    })
    if (!result.ok) {
      console.warn(`[intake] embedding failed: ${result.code}`)
      return null
    }
    const [vector] = result.embeddings
    return vector ? { vector, provider } : null
  } catch (error) {
    console.warn(
      `[intake] embedding failed: ${error instanceof Error ? error.name : "error"}`,
    )
    return null
  }
}

/** Remembers the model whose vectors are in use, when none is remembered. */
export async function rememberFingerprint(
  db: Db,
  provider: EmbeddingsProvider,
): Promise<void> {
  const embeddingFingerprintNow = embeddingFingerprint(provider)
  await db.installSettings.upsert({
    where: { id: "install" },
    create: { embeddingFingerprint: embeddingFingerprintNow },
    update: {},
  })
  await db.installSettings.updateMany({
    where: { id: "install", embeddingFingerprint: null },
    data: { embeddingFingerprint: embeddingFingerprintNow },
  })
}
