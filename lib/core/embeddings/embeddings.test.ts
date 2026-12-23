import { ok } from "@kaperkunde/next-kit"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest"

import { readEnv } from "@/lib/env"
import { makeApp, makeIssue, makeReport } from "@/test/factories"
import { createTestDb, type TestDb } from "@/test/db"
import { resetOverrides, useFakes } from "@/test/fakes"

import { openAICompatibleEmbeddings } from "./client"
import { openAICompatible, type PackageOptions } from "./openai-compatible"
import { embeddingsStatus, reembedBatch } from "./reembed"

const config = (more: Record<string, string> = {}) =>
  readEnv({ DATABASE_URL: "postgresql://x", ...more })

describe("the package adapter", () => {
  it("hands the settings to the package", async () => {
    let seen: PackageOptions | undefined
    const provider = openAICompatible(
      config({
        KAIDO_EMBEDDINGS_API_KEY: "k",
        KAIDO_EMBEDDINGS_HEADERS: '{"x-user":"kaido"}',
        KAIDO_EMBEDDINGS_RPM: "60",
      }),
      (options) => {
        seen = options
        return {
          name: "openai-compatible",
          model: options.model,
          embed: async () =>
            ok({ embeddings: [], usage: { tokens: 0, requests: 0 } }),
        }
      },
    )
    expect(seen).toMatchObject({
      baseUrl: "https://api.openai.com/v1",
      apiKey: "k",
      model: "text-embedding-3-small",
      dimensions: 1024,
      headers: { "x-user": "kaido" },
      requestsPerMinute: 60,
    })
    expect(provider.dimensions).toBe(1024)
    expect(await provider.embed(["a"])).toMatchObject({ ok: true })
  })

  it("returns a thrown network failure", async () => {
    const provider = openAICompatible(config(), () => ({
      name: "openai-compatible",
      model: "m",
      embed: async () => {
        throw new TypeError("fetch failed")
      },
    }))
    expect(await provider.embed(["a"])).toMatchObject({ code: "UNAVAILABLE" })
  })

  it("sends text unencrypted only on a local network", () => {
    const at = (url: string) => () =>
      openAICompatible(
        config({ KAIDO_EMBEDDINGS_BASE_URL: url }),
        openAICompatibleEmbeddings,
      )
    for (const url of [
      "https://embed.example/v1",
      "http://localhost:11434/v1",
      "http://127.0.0.1:11434/v1",
      "http://ollama:11434/v1",
      "http://10.0.0.5/v1",
    ]) {
      expect(at(url)).not.toThrow()
    }
    for (const url of [
      "http://embed.example/v1",
      "http://8.8.8.8/v1",
      "https://user:pw@embed.example/v1",
      "nonsense",
    ]) {
      expect(at(url)).toThrow(/KAIDO_EMBEDDINGS_BASE_URL/)
    }
  })

  it("refuses headers that are not an object of strings", () => {
    expect(() =>
      openAICompatible(
        config({ KAIDO_EMBEDDINGS_HEADERS: "[1]" }),
        openAICompatibleEmbeddings,
      ),
    ).toThrow(/KAIDO_EMBEDDINGS_HEADERS/)
  })
})

describe("re-embedding", () => {
  let test: TestDb
  let fakes: ReturnType<typeof useFakes>
  beforeAll(async () => {
    test = await createTestDb()
  })
  afterAll(() => test.close())
  beforeEach(() => {
    fakes = useFakes()
  })
  afterEach(resetOverrides)

  it("works through reports and issues in batches", async () => {
    const app = await makeApp(test.db)
    for (const text of ["one", "two"]) {
      const issue = await makeIssue(test.db, { appId: app.id })
      await makeReport(test.db, { issueId: issue.id, text })
    }
    expect(await embeddingsStatus(test.db)).toMatchObject({
      staleReports: 2,
      staleIssues: 2,
    })

    fakes.embeddings.down = true
    expect(await reembedBatch(test.db)).toMatchObject({ code: "UNAVAILABLE" })
    fakes.embeddings.down = false

    expect(await reembedBatch(test.db, { limit: 3 })).toMatchObject({
      done: 3,
      remaining: 1,
    })
    expect(await reembedBatch(test.db, { limit: 3 })).toMatchObject({
      done: 1,
      remaining: 0,
    })
    expect(await embeddingsStatus(test.db)).toMatchObject({
      staleReports: 0,
      staleIssues: 0,
    })
    const settings = await test.db.installSettings.findUniqueOrThrow({
      where: { id: "install" },
    })
    expect(settings.embeddingFingerprint).toBe("fake:fake:1024")
  })
})
