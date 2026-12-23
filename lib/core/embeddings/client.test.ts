import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { openAICompatibleEmbeddings, type ClientOptions } from "./client"

type Seen = { url: string; headers: IncomingMessage["headers"]; body: Body }
type Body = { model: string; input: string[]; dimensions: number }
/** A status with headers and a body, or nothing: never answers. */
type Answer = {
  status?: number
  headers?: Record<string, string>
  body?: unknown
} | null

let server: Server
let baseUrl: string
let seen: Seen[] = []
let answer: (body: Body, attempt: number) => Answer

/** A vector per text, sent back to front to show the index is read. */
const vectors = (body: Body): Answer => ({
  body: {
    data: body.input
      .map((text, index) => ({ index, embedding: [text.length, 0, 0] }))
      .reverse(),
    usage: { total_tokens: 7 },
  },
})

beforeAll(async () => {
  server = createServer((request, response) => {
    let raw = ""
    request.on("data", (chunk) => (raw += chunk))
    request.on("end", () => {
      const body = JSON.parse(raw) as Body
      seen.push({ url: request.url!, headers: request.headers, body })
      const reply = answer(body, seen.length)
      if (!reply) return
      response.writeHead(reply.status ?? 200, reply.headers)
      response.end(
        typeof reply.body === "string"
          ? reply.body
          : JSON.stringify(reply.body ?? {}),
      )
    })
  })
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  )
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/`
})
afterAll(() => {
  server.closeAllConnections()
  server.close()
})
beforeEach(() => {
  seen = []
  answer = vectors
})

const client = (more: Partial<ClientOptions> = {}) =>
  openAICompatibleEmbeddings({
    baseUrl,
    apiKey: "secret-key",
    model: "m",
    dimensions: 3,
    headers: { "x-account": "support" },
    retryDelayMs: 1,
    ...more,
  } as ClientOptions)

describe("the embeddings endpoint", () => {
  it("posts the texts and returns unit vectors in order", async () => {
    const result = await client().embed(["aa", "b", "aa"])
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({
      url: "/v1/embeddings",
      headers: {
        authorization: "Bearer secret-key",
        "x-account": "support",
        "content-type": "application/json",
      },
      body: { model: "m", input: ["aa", "b"], dimensions: 3 },
    })
    expect(result).toMatchObject({
      ok: true,
      usage: { tokens: 7, requests: 1 },
    })
    if (!result.ok) return
    expect(result.embeddings.map((v) => [...v])).toEqual([
      [1, 0, 0],
      [1, 0, 0],
      [1, 0, 0],
    ])
  })

  it("splits many and long texts into several requests", async () => {
    const many = Array.from({ length: 150 }, (_, i) => `text ${i}`)
    expect(await client().embed(many)).toMatchObject({ ok: true })
    expect(seen.map((s) => s.body.input.length)).toEqual([100, 50])

    seen = []
    const long = ["a", "b", "c", "d"].map((c) => c.repeat(8_000))
    expect(await client().embed(long)).toMatchObject({ ok: true })
    expect(seen.map((s) => s.body.input.length)).toEqual([3, 1])
  })

  it("retries a server error and a rate limit", async () => {
    answer = (body, attempt) =>
      attempt === 1
        ? { status: 503 }
        : attempt === 2
          ? { status: 429, headers: { "retry-after": "0" } }
          : vectors(body)
    expect(await client().embed(["a"])).toMatchObject({ ok: true })
    expect(seen).toHaveLength(3)
  })

  it.each([
    [400, "INVALID", 1],
    [401, "UNAUTHORIZED", 1],
    [429, "RATE_LIMITED", 3],
    [500, "UNAVAILABLE", 3],
  ])("returns a %i as %s", async (status, code, requests) => {
    answer = () => ({ status, body: "secret-key and the text: private" })
    const result = await client().embed(["private"])
    expect(result).toMatchObject({ ok: false, code, status })
    expect(JSON.stringify(result)).not.toMatch(/secret-key|private/)
    expect(seen).toHaveLength(requests)
  })

  it("does not wait past the caller's deadline", async () => {
    answer = () => ({ status: 429, headers: { "retry-after": "30" } })
    const provider = client()
    const soon = () => ({ deadline: Date.now() + 1_000 })
    expect(await provider.embed(["a"], soon())).toMatchObject({
      code: "RATE_LIMITED",
    })
    // The next caller does not knock while the pause lasts.
    expect(await provider.embed(["b"], soon())).toMatchObject({
      code: "RATE_LIMITED",
    })
    expect(seen).toHaveLength(1)
  })

  it("gives up on a server that does not answer", async () => {
    answer = () => null
    expect(await client({ timeoutMs: 50 }).embed(["a"])).toMatchObject({
      code: "UNAVAILABLE",
    })
    expect(seen).toHaveLength(3)
  })

  it("stops when the caller does", async () => {
    answer = () => null
    await expect(
      client().embed(["a"], { signal: AbortSignal.timeout(50) }),
    ).rejects.toThrow()
    expect(seen).toHaveLength(1)
  })

  it("returns a refused connection", async () => {
    const result = await client({ baseUrl: "http://127.0.0.1:1/v1" }).embed([
      "a",
    ])
    expect(result).toMatchObject({ code: "UNAVAILABLE" })
  })

  it("does not follow a redirect with the key", async () => {
    answer = () => ({
      status: 307,
      headers: { location: "http://127.0.0.1:1/elsewhere" },
    })
    expect(await client().embed(["a"])).toMatchObject({ ok: false })
  })

  it.each([
    ["wrong dimensions", { data: [{ index: 0, embedding: [1, 2] }] }],
    ["no data", { data: [] }],
    ["not numbers", { data: [{ index: 0, embedding: ["1", 2, 3] }] }],
    ["a wrong index", { data: [{ index: 1, embedding: [1, 2, 3] }] }],
    ["not JSON", "<html>"],
  ])("refuses an answer with %s", async (_, body) => {
    answer = () => ({ body })
    expect(await client().embed(["a"])).toMatchObject({ code: "UNAVAILABLE" })
  })
})
