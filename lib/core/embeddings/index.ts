import type { EmbeddingsProvider } from "@/lib/core/contracts/embeddings"
import { overrides } from "@/lib/core/overrides"
import { env } from "@/lib/env"

import { createFakeEmbeddings } from "./fake"
import { openAICompatible, type PackageFactory } from "./openai-compatible"

// TODO(seam:intake): once a `@kaperkunde/ai` with `/embeddings` is published,
// pin it and import `openAICompatibleEmbeddings` here in place of this.
const openAICompatibleEmbeddings = undefined as PackageFactory | undefined

let provider: EmbeddingsProvider | undefined

/**
 * The provider the environment asks for. Kept: the rate gate and the cache
 * belong to it. Throws when the settings cannot work.
 */
export function getEmbeddings(): EmbeddingsProvider {
  if (overrides.embeddings) return overrides.embeddings
  if (provider) return provider
  const config = env()
  return (provider =
    config.KAIDO_EMBEDDINGS_PROVIDER === "fake"
      ? createFakeEmbeddings({ dimensions: config.KAIDO_EMBEDDINGS_DIMENSIONS })
      : openAICompatible(config, openAICompatibleEmbeddings))
}
