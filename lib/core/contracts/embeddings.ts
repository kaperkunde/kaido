import type { Result } from "@kaperkunde/next-kit"

/**
 * What Kaido asks of an embedding model. Wave 2 adapts @kaperkunde/ai's
 * OpenAI-compatible implementation (batching, cache) to this.
 */
export interface EmbeddingsProvider {
  /** "openai-compatible" or "fake". */
  readonly id: string
  readonly model: string
  /** What the model returns, at most 1024. Stored vectors are padded to 1024. */
  readonly dimensions: number
  /** One unit-normalised vector of `dimensions` numbers per text, in order. */
  embed(
    texts: string[],
    inputType: "document" | "query",
    options?: { deadline?: number },
  ): Promise<Result<{ vectors: Float32Array[] }>>
}
