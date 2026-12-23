import { fail, ok } from "@kaperkunde/next-kit"

import type {
  EmbedResult,
  EmbeddingErrorCode,
  EmbeddingUsage,
} from "@/lib/core/contracts/embeddings"

import type { PackageFactory, PackageOptions } from "./openai-compatible"

/**
 * `POST {baseUrl}/embeddings`, as OpenAI and the servers that speak it answer
 * it. Stands in for `openAICompatibleEmbeddings` of `@kaperkunde/ai` until
 * that is published. Nothing here logs, and no message repeats a key, a header
 * or an answer's body, which can quote the texts sent. Server only.
 */

export type ClientOptions = PackageOptions & {
  /** Per attempt. */
  timeoutMs?: number
  /** The first pause before a retry; it doubles. */
  retryDelayMs?: number
}

const TIMEOUT_MS = 20_000
const RETRY_DELAY_MS = 1_000
const MAX_RETRIES = 2
/** A server may not ask for a longer pause than this. */
const MAX_PAUSE_MS = 60_000
/** How long one request may wait for its turn and its retries. */
const MAX_WAIT_MS = 45_000
/** Per request. About four characters are one token. */
const MAX_BATCH_ITEMS = 100
const MAX_BATCH_CHARS = 24_000

/** A text over the limit on its own goes alone: the provider decides. */
function batches(texts: readonly string[]): string[][] {
  const all: string[][] = []
  let chars = 0
  for (const text of texts) {
    const current = all.at(-1)
    if (
      !current ||
      current.length >= MAX_BATCH_ITEMS ||
      chars + text.length > MAX_BATCH_CHARS
    ) {
      all.push([text])
      chars = text.length
    } else {
      current.push(text)
      chars += text.length
    }
  }
  return all
}

/** A Retry-After header (seconds or an HTTP date) in milliseconds. */
function retryAfter(response: Response): number | undefined {
  const value = response.headers.get("retry-after")?.trim()
  if (!value) return undefined
  const seconds = Number(value)
  const ms = Number.isFinite(seconds)
    ? seconds * 1000
    : Date.parse(value) - Date.now()
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined
}

function unit(values: number[]): Float32Array {
  const length = Math.hypot(...values) || 1
  return Float32Array.from(values, (value) => value / length)
}

/** An answer's vectors in input order, or none if it is not one. */
function vectorsOf(
  body: unknown,
  count: number,
  dimensions: number,
): Float32Array[] | null {
  const data = (body as { data?: unknown } | null)?.data
  if (!Array.isArray(data) || data.length !== count) return null
  const vectors = new Array<Float32Array | undefined>(count)
  for (const [position, item] of data.entries()) {
    const { index = position, embedding } = (item ?? {}) as {
      index?: unknown
      embedding?: unknown
    }
    if (
      typeof index !== "number" ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= count ||
      vectors[index] ||
      !Array.isArray(embedding) ||
      embedding.length !== dimensions ||
      !embedding.every((value) => Number.isFinite(value))
    ) {
      return null
    }
    vectors[index] = unit(embedding as number[])
  }
  return vectors as Float32Array[]
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const stop = () => {
      clearTimeout(timer)
      reject(signal!.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop)
      resolve()
    }, ms)
    signal?.addEventListener("abort", stop, { once: true })
  })

type Failure = {
  code: EmbeddingErrorCode
  message: string
  status: number
  retryAfterMs: number
}

type Batch = { vectors: Float32Array[]; tokens: number } | Failure

export const openAICompatibleEmbeddings = ((options: ClientOptions) => {
  const {
    model,
    dimensions,
    requestsPerMinute,
    timeoutMs = TIMEOUT_MS,
    retryDelayMs = RETRY_DELAY_MS,
  } = options
  const url = new URL(options.baseUrl)
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/embeddings`
  const headers = new Headers({ "content-type": "application/json" })
  if (options.apiKey) {
    headers.set("authorization", `Bearer ${options.apiKey}`)
  }
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    headers.set(name, value)
  }
  const interval = requestsPerMinute ? 60_000 / requestsPerMinute : 0
  /** When the next request may go: pacing, and the pause after a 429. */
  let nextAt = 0

  const failure = (
    code: EmbeddingErrorCode,
    message: string,
    status = 0,
    retryAfterMs = 0,
  ): Failure => ({ code, message, status, retryAfterMs })

  const send = async (
    input: string[],
    deadline: number,
    signal: AbortSignal | undefined,
  ): Promise<Batch> => {
    const body = JSON.stringify({ model, input, dimensions })
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted()
      // Another caller may take the slot while this one waits.
      while (nextAt > Date.now()) {
        if (nextAt > deadline) {
          return failure(
            "RATE_LIMITED",
            "The embeddings service is rate limited.",
            429,
            nextAt - Date.now(),
          )
        }
        await sleep(nextAt - Date.now(), signal)
      }
      nextAt = Date.now() + interval

      const backoff = retryDelayMs * 2 ** attempt
      /** Whether another try fits, after this pause. */
      const again = (pause: number) =>
        attempt < MAX_RETRIES && Date.now() + pause <= deadline
      const timeout = AbortSignal.timeout(timeoutMs)
      let response: Response
      let text: string
      try {
        response = await fetch(url, {
          method: "POST",
          headers,
          body,
          // The key and the texts go to the configured address only.
          redirect: "error",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        })
        text = await response.text()
      } catch {
        signal?.throwIfAborted()
        if (!again(backoff)) {
          return failure(
            "UNAVAILABLE",
            "The embeddings service did not answer.",
          )
        }
        await sleep(backoff, signal)
        continue
      }

      const { status } = response
      if (response.ok) {
        let payload: unknown = null
        try {
          payload = JSON.parse(text)
        } catch {
          // Answered below as an answer that cannot be used.
        }
        const vectors = vectorsOf(payload, input.length, dimensions)
        if (!vectors) {
          return failure(
            "UNAVAILABLE",
            "The embeddings service sent an answer that cannot be used.",
            status,
          )
        }
        const tokens = (payload as { usage?: { total_tokens?: unknown } }).usage
          ?.total_tokens
        return { vectors, tokens: typeof tokens === "number" ? tokens : 0 }
      }

      const pause = Math.min(retryAfter(response) ?? backoff, MAX_PAUSE_MS)
      // Every caller waits this out, not only the one that was told.
      if (status === 429) nextAt = Math.max(nextAt, Date.now() + pause)
      const passing = status === 429 || status >= 500
      if (passing && again(pause)) {
        await sleep(pause, signal)
        continue
      }
      return failure(
        status === 429
          ? "RATE_LIMITED"
          : status === 401 || status === 403
            ? "UNAUTHORIZED"
            : status >= 500
              ? "UNAVAILABLE"
              : "INVALID",
        `The embeddings service answered ${status}.`,
        status,
        passing ? pause : 0,
      )
    }
  }

  return {
    name: "openai-compatible",
    model,
    async embed(texts, call = {}): Promise<EmbedResult> {
      const usage: EmbeddingUsage = { tokens: 0, requests: 0 }
      const found = new Map<string, Float32Array>()
      // Each text is paid for once, however often it was asked for.
      for (const input of batches([...new Set(texts)])) {
        const deadline = Math.min(
          Date.now() + MAX_WAIT_MS,
          call.deadline ?? Infinity,
        )
        const batch = await send(input, deadline, call.signal)
        if (!("vectors" in batch)) {
          const { code, message, ...more } = batch
          return {
            ...fail<EmbeddingErrorCode>(code, message, more),
            usage,
          }
        }
        usage.tokens += batch.tokens
        usage.requests += 1
        input.forEach((value, i) => found.set(value, batch.vectors[i]!))
      }
      return ok({
        embeddings: texts.map((value) => found.get(value)!),
        usage,
      })
    },
  }
}) satisfies PackageFactory
