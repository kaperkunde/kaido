import { createHash } from "node:crypto"

import { ok } from "@kaperkunde/next-kit"

import type { EmbeddingsProvider } from "@/lib/core/contracts/embeddings"

/**
 * Deterministic vectors for tests and development: the same text gives the
 * same vector, different texts are nearly unrelated. `setSimilarity` forces
 * the cosine similarity of two texts.
 */

export type FakeEmbeddings = EmbeddingsProvider & {
  /** Call before the second text is first embedded. */
  setSimilarity(first: string, second: string, similarity: number): void
  /** While true, embed() fails. */
  down: boolean
  /** The texts asked for, in order. */
  calls: string[]
}

function normalise(vector: Float32Array): Float32Array {
  const length = Math.hypot(...vector) || 1
  return vector.map((n) => n / length)
}

function randomVector(seed: string, dimensions: number): Float32Array {
  const out = new Float32Array(dimensions)
  let block: Buffer = Buffer.alloc(0)
  for (let i = 0; i < dimensions; i++) {
    if (i % 16 === 0) {
      block = createHash("sha256").update(`${i}:${seed}`).digest()
    }
    out[i] = block.readInt16LE((i % 16) * 2) / 32768
  }
  return normalise(out)
}

export function createFakeEmbeddings({
  dimensions = 1024,
}: { dimensions?: number } = {}): FakeEmbeddings {
  const forced = new Map<string, Float32Array>()
  const vectorFor = (text: string) =>
    forced.get(text) ?? randomVector(text, dimensions)

  const provider: FakeEmbeddings = {
    name: "fake",
    model: "fake",
    dimensions,
    down: false,
    calls: [],
    async embed(texts) {
      const usage = { tokens: 0, requests: 0 }
      if (provider.down) {
        return {
          ok: false,
          code: "UNAVAILABLE",
          message: "The embedding service did not answer.",
          usage,
        }
      }
      provider.calls.push(...texts)
      return ok({ embeddings: texts.map(vectorFor), usage })
    },
    setSimilarity(first, second, similarity) {
      const a = vectorFor(first)
      const noise = randomVector(`other:${second}`, dimensions)
      const along = noise.reduce((sum, n, i) => sum + n * (a[i] as number), 0)
      const across = normalise(
        noise.map((n, i) => n - along * (a[i] as number)),
      )
      const rest = Math.sqrt(Math.max(0, 1 - similarity * similarity))
      forced.set(first, a)
      forced.set(
        second,
        a.map((n, i) => similarity * n + rest * (across[i] as number)),
      )
    },
  }
  return provider
}
