#!/usr/bin/env node
/**
 * Prints how similar pairs of texts are under the configured embedding model,
 * to help pick an app's two duplicate thresholds. Thresholds differ per model.
 *
 *   node --env-file=.env scripts/calibrate-duplicates.mjs pairs.json
 *
 * The file is a JSON list of { "a": "…", "b": "…", "same": true }.
 */
import { readFile } from "node:fs/promises"

const file = process.argv[2]
if (!file) {
  console.error("Usage: calibrate-duplicates.mjs pairs.json")
  process.exit(1)
}

const env = (name) => process.env[name]?.trim() || undefined
const baseUrl = env("KAIDO_EMBEDDINGS_BASE_URL") ?? "https://api.openai.com/v1"
const model = env("KAIDO_EMBEDDINGS_MODEL") ?? "text-embedding-3-small"
const apiKey = env("KAIDO_EMBEDDINGS_API_KEY")

const pairs = JSON.parse(await readFile(file, "utf8"))
const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/embeddings`, {
  method: "POST",
  redirect: "error",
  headers: {
    "content-type": "application/json",
    ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    ...JSON.parse(env("KAIDO_EMBEDDINGS_HEADERS") ?? "{}"),
  },
  body: JSON.stringify({
    model,
    input: pairs.flatMap((pair) => [pair.a, pair.b]),
    dimensions: Number(env("KAIDO_EMBEDDINGS_DIMENSIONS") ?? 1024),
  }),
})
if (!response.ok) {
  console.error(`The embeddings service answered ${response.status}.`)
  process.exit(1)
}
const { data } = await response.json()
const vectors = [...data]
  .sort((x, y) => x.index - y.index)
  .map((item) => item.embedding)

const dot = (x, y) => x.reduce((sum, n, i) => sum + n * y[i], 0)
const cosine = (x, y) => dot(x, y) / Math.sqrt(dot(x, x) * dot(y, y))

const scored = pairs
  .map((pair, i) => ({
    ...pair,
    similarity: cosine(vectors[2 * i], vectors[2 * i + 1]),
  }))
  .sort((x, y) => y.similarity - x.similarity)

console.log(`model ${model}`)
for (const { similarity, same, a, b } of scored) {
  const label = same === undefined ? " " : same ? "same     " : "different"
  console.log(
    `${similarity.toFixed(3)}  ${label}  ${a.slice(0, 40)} | ${b.slice(0, 40)}`,
  )
}
