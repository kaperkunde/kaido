import type { Result } from "@kaperkunde/next-kit"

/**
 * What Kaido asks of an embedding model. The shape is that of
 * `@kaperkunde/ai/embeddings`, whose provider is used as it is once that
 * export is published; Kaido only requires `dimensions` to be set.
 */

/** Sent to gateways that embed stored texts and searches differently. */
export type EmbeddingInputType = "document" | "query"

export type EmbedOptions = {
  /** Defaults to `document`. */
  inputType?: EmbeddingInputType
  /** Ends the call from outside; `embed` then throws the signal's reason. */
  signal?: AbortSignal
  /** Epoch ms after which to stop waiting out rate limits. */
  deadline?: number
}

export type EmbeddingUsage = {
  /** Tokens the provider reported; 0 where it reports none. */
  tokens: number
  requests: number
}

export type EmbeddingErrorCode =
  "INVALID" | "UNAUTHORIZED" | "RATE_LIMITED" | "UNAVAILABLE"

/** One unit-length vector per text, in input order. */
export type EmbedResult = Result<
  { embeddings: Float32Array[]; usage: EmbeddingUsage },
  EmbeddingErrorCode,
  { status: number; retryAfterMs: number; usage: EmbeddingUsage }
>

export interface EmbeddingsProvider {
  /** "openai-compatible" or "fake". */
  readonly name: string
  readonly model: string
  /** At most 1024. Stored vectors are zero-padded to 1024. */
  readonly dimensions: number
  embed(texts: readonly string[], options?: EmbedOptions): Promise<EmbedResult>
}
