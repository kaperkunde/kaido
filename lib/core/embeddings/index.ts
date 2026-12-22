import { fail } from "@kaperkunde/next-kit"

import type { EmbeddingsProvider } from "@/lib/core/contracts/embeddings"
import { overrides } from "@/lib/core/overrides"
import { env } from "@/lib/env"

import { createFakeEmbeddings } from "./fake"

let fake: EmbeddingsProvider | undefined

/** The provider the environment asks for. */
export function getEmbeddings(): EmbeddingsProvider {
  if (overrides.embeddings) return overrides.embeddings
  const config = env()
  if (config.KAIDO_EMBEDDINGS_PROVIDER === "fake") {
    return (fake ??= createFakeEmbeddings({
      dimensions: config.KAIDO_EMBEDDINGS_DIMENSIONS,
    }))
  }
  // TODO(seam:intake): openAICompatibleEmbeddings from @kaperkunde/ai/embeddings
  // (baseUrl, apiKey, model, dimensions, headers, requestsPerMinute), once a
  // version with that export is published and pinned.
  return {
    name: "openai-compatible",
    model: config.KAIDO_EMBEDDINGS_MODEL,
    dimensions: config.KAIDO_EMBEDDINGS_DIMENSIONS,
    embed: async () => ({
      ...fail("UNAVAILABLE", "The embedding provider is not built yet."),
      usage: { tokens: 0, requests: 0 },
    }),
  }
}
