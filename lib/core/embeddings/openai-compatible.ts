import { isIP } from "node:net"

import { fail } from "@kaperkunde/next-kit"
import { isPublicAddress } from "@kaperkunde/security/net"
import { z } from "zod"

import type { EmbeddingsProvider } from "@/lib/core/contracts/embeddings"
import type { Env } from "@/lib/env"

/**
 * The one file that knows `@kaperkunde/ai/embeddings`: it turns Kaido's
 * settings into that package's options. Requests, batching, retries, pacing
 * and the cache are the package's.
 */

export type PackageOptions = {
  baseUrl: string
  apiKey?: string
  model: string
  dimensions: number
  headers?: Record<string, string>
  requestsPerMinute?: number
  cacheSize?: number
}

/** `openAICompatibleEmbeddings`, as far as Kaido uses it. */
export type PackageFactory = (
  options: PackageOptions,
) => Pick<EmbeddingsProvider, "name" | "model" | "embed">

const headersSchema = z.record(z.string(), z.string())

function parseHeaders(json: string): Record<string, string> {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    value = undefined
  }
  const parsed = headersSchema.safeParse(value)
  if (!parsed.success) {
    // The value is not repeated: it may hold a secret.
    throw new Error("KAIDO_EMBEDDINGS_HEADERS is not a JSON object of strings")
  }
  return parsed.data
}

/** A name or address that stays on the operator's own network. */
function isLocalHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "")
  if (isIP(host)) return !isPublicAddress(host)
  // "localhost", and a compose service such as "ollama".
  return !host.includes(".") || host.endsWith(".localhost")
}

/** Report text and the key only travel unencrypted on a local network. */
function checkBaseUrl(baseUrl: string): string {
  const url = URL.canParse(baseUrl) ? new URL(baseUrl) : null
  const allowed =
    url &&
    !url.username &&
    !url.password &&
    (url.protocol === "https:" ||
      (url.protocol === "http:" && isLocalHost(url.hostname)))
  if (!allowed) {
    throw new Error(
      "KAIDO_EMBEDDINGS_BASE_URL must be https, or http to a local host",
    )
  }
  return baseUrl
}

export function packageOptions(config: Env): PackageOptions {
  return {
    baseUrl: checkBaseUrl(config.KAIDO_EMBEDDINGS_BASE_URL),
    apiKey: config.KAIDO_EMBEDDINGS_API_KEY,
    model: config.KAIDO_EMBEDDINGS_MODEL,
    dimensions: config.KAIDO_EMBEDDINGS_DIMENSIONS,
    headers: config.KAIDO_EMBEDDINGS_HEADERS
      ? parseHeaders(config.KAIDO_EMBEDDINGS_HEADERS)
      : undefined,
    requestsPerMinute: config.KAIDO_EMBEDDINGS_RPM,
    cacheSize: 500,
  }
}

/** The package's provider as Kaido's seam: a network failure is returned. */
export function openAICompatible(
  config: Env,
  create: PackageFactory | undefined,
): EmbeddingsProvider {
  const options = packageOptions(config)
  const inner = create?.(options)
  const unavailable = (message: string) => ({
    ...fail("UNAVAILABLE", message),
    usage: { tokens: 0, requests: 0 },
  })
  return {
    name: "openai-compatible",
    model: options.model,
    dimensions: options.dimensions,
    async embed(texts, call) {
      if (!inner) {
        return unavailable("This build has no embeddings client yet.")
      }
      try {
        return await inner.embed(texts, call)
      } catch {
        return unavailable("The embeddings service did not answer.")
      }
    },
  }
}
