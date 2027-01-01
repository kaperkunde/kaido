import {
  capabilitiesOf,
  DEFAULT_LIMITS,
  type SessionBackend,
  type TokenUsage,
} from "@kaperkunde/agent-sessions"
import { coreOf, fakeHarness } from "@kaperkunde/agent-sessions/conformance"
import { createSessionsMcpServer } from "@kaperkunde/agent-sessions/mcp"
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server"
import { describe, expect, it } from "vitest"
import { z } from "zod"

import { claudeSessionsFixer } from "./claude-sessions"

/** Kaido against the protocol's own server, over providers in memory. */
function fixerFor(backend: SessionBackend) {
  const handler = createMcpHandler(() => createSessionsMcpServer(backend), {
    legacy: "stateless",
  })
  return claudeSessionsFixer({
    url: "http://sessions:8080/mcp",
    token: "test-token-0123456789",
    fetch: async (input, init) =>
      handler.fetch(new Request(input as string, init)),
  })
}

const RESETS = "2030-01-01T00:00:00.000Z"

/** A provider that counts tokens against a budget, with no plan. */
function selfHosted(budget: TokenUsage["budget"]) {
  const harness = fakeHarness()
  const backend: SessionBackend = {
    ...coreOf(harness.backend),
    usage: {
      tokens: async () => ({
        scope: "provider",
        period_start: null,
        input_tokens: 10,
        output_tokens: 2,
        cached_tokens: null,
        cost: null,
        budget,
        by_model: [],
      }),
    },
  }
  return { harness, backend }
}

const budget = (used_percent: number) => ({
  limit: 1000,
  used_percent,
  resets_at: RESETS,
  unit: "tokens" as const,
})

describe("an agent sessions provider", () => {
  it("reads a token budget as the plan", async () => {
    const { backend } = selfHosted(budget(96))
    expect(capabilitiesOf(backend)).toEqual(["usage.tokens"])
    const fixer = fixerFor(backend)
    expect(await fixer.usage()).toEqual({
      ok: true,
      budget: true,
      extra: false,
      windows: [{ usedPercent: 96, resetsAt: new Date(RESETS), shared: true }],
    })
    // With no sign-in, prompts or archive, it says so and carries on.
    expect(await fixer.status()).toMatchObject({
      ok: true,
      signedIn: true,
      signsIn: false,
    })
    expect(await fixer.decline("s", "No", "r")).toMatchObject({
      code: "NOT_FOUND",
    })
    expect(await fixer.archive("s")).toMatchObject({ code: "NOT_FOUND" })
  })

  it("cannot say how much is left without a budget", async () => {
    const fixer = fixerFor(selfHosted(null).backend)
    expect(await fixer.usage()).toMatchObject({ ok: false })
  })

  it("starts a session with no connectors, and tells a spent budget", async () => {
    const { harness, backend } = selfHosted(budget(100))
    const fixer = fixerFor(backend)
    const started = await fixer.start({
      repo: "acme/app",
      baseBranch: "main",
      task: "Fix it",
      title: "Kaido fix",
    })
    expect(started).toMatchObject({ ok: true })
    const id = harness.addSession()
    harness.hear(id, "Go")
    harness.endTurn(id, "success")
    expect(await fixer.poll(id)).toMatchObject({
      state: "turn_ended",
      limitedUntil: RESETS,
    })
  })

  it("takes the session's own word that it is out of usage", async () => {
    const harness = fakeHarness()
    const get = harness.backend.get.bind(harness.backend)
    let until: string | null = RESETS
    const backend: SessionBackend = {
      ...coreOf(harness.backend),
      get: async (id) => {
        const found = await get(id)
        return {
          ...found,
          session: {
            ...found.session,
            limited: { until, reason: "Budget spent." },
          },
        }
      },
    }
    const fixer = fixerFor(backend)
    const id = harness.addSession()
    harness.hear(id, "Go")
    expect(await fixer.poll(id)).toMatchObject({ limitedUntil: RESETS })
    until = null
    expect(await fixer.poll(id)).toMatchObject({ limited: true })
  })
})

describe("a provider that clones fewer repositories than a fix reads", () => {
  it("starts with those that fit and names the rest in the task", async () => {
    const harness = fakeHarness()
    const given: { repos: string[]; task: string }[] = []
    const start = harness.backend.start.bind(harness.backend)
    const fixer = fixerFor({
      ...coreOf(harness.backend),
      limits: { extra_repos: 0 },
      start: async (spec) => {
        given.push({
          repos: spec.repos.map((one) => one.repo),
          task: spec.task,
        })
        return start(spec)
      },
    })
    const started = await fixer.start({
      repo: "acme/app",
      baseBranch: "main",
      readRepos: ["acme/ui", "acme/api"],
      task: "Fix it",
      title: "Kaido fix",
    })
    expect(started).toMatchObject({
      ok: true,
      readsLeft: ["acme/ui", "acme/api"],
    })
    expect(given).toEqual([
      {
        repos: ["acme/app"],
        task: expect.stringContaining(
          "- acme/api: read-only, clone it yourself if needed.",
        ),
      },
    ])
    expect(given[0]!.task).toMatch(/^Fix it\n\n/)
  })
})

describe("how long a task may be", () => {
  const run = { repo: "acme/app", baseBranch: "main", title: "Kaido fix" }

  it("is what the provider says, and it takes one that long", async () => {
    const harness = fakeHarness()
    const fixer = fixerFor({
      ...coreOf(harness.backend),
      limits: { task_chars: 90_000 },
    })
    expect(await fixer.status()).toMatchObject({ ok: true, taskChars: 90_000 })
    const start = (length: number) =>
      fixer.start({ ...run, task: "t".repeat(length) })
    expect(await start(90_000)).toMatchObject({ ok: true })
    expect(await start(90_001)).toMatchObject({ ok: false })
  })

  it("is the protocol's where the provider sets none of its own", async () => {
    const fixer = fixerFor(coreOf(fakeHarness().backend))
    expect(await fixer.status()).toMatchObject({
      taskChars: DEFAULT_LIMITS.task_chars,
    })
  })
})

describe("a provider that makes environments", () => {
  const asked = { name: "Kaido kaido.example.org 1", host: "kaido.example.org" }

  it("is asked for Kaido's host beside its usual ones", async () => {
    const { backend } = fakeHarness()
    const specs: unknown[] = []
    const fixer = fixerFor({
      ...coreOf(backend),
      environments: {
        list: async () => [],
        create: async (spec) => {
          specs.push(spec)
          return {
            environment: { id: "env_1", name: spec.name, kind: "fake" },
            created: true,
            note: "Made.\nPrivate.",
          }
        },
      },
    })
    expect(await fixer.status()).toMatchObject({
      environments: { repos: null },
    })
    expect(await fixer.makeEnvironment(asked)).toEqual({
      ok: true,
      id: "env_1",
      note: "Made. Private.",
    })
    expect(specs).toEqual([
      {
        name: asked.name,
        setupScript: "",
        toolchain: [],
        network: { defaultHosts: true, allowedHosts: [asked.host] },
      },
    ])
    // What the server refuses is said in its words.
    expect(
      await fixer.makeEnvironment({ ...asked, host: "*.example.org" }),
    ).toMatchObject({
      code: "INVALID",
      message: expect.stringContaining("exact public host names"),
    })
  })

  it("is not asked where it does not announce it", async () => {
    const fixer = fixerFor(coreOf(fakeHarness().backend))
    expect(await fixer.status()).not.toHaveProperty("environments")
    expect(await fixer.makeEnvironment(asked)).toMatchObject({
      code: "NOT_FOUND",
    })
  })

  it("names the repositories where the server binds one to them", async () => {
    let announced = ["environments", "environments.create"]
    const given: unknown[] = []
    const handler = createMcpHandler(
      () => {
        const server = new McpServer({ name: "bound", version: "1.0.0" })
        server.registerTool(
          "provider_info",
          { inputSchema: z.object({}) },
          async () => ({
            content: [],
            structuredContent: { capabilities: announced },
          }),
        )
        server.registerTool(
          "create_environment",
          {
            inputSchema: z.object({
              name: z.string(),
              default_hosts: z.boolean(),
              allowed_hosts: z.array(z.string()),
              repos: z.array(z.string()).max(7).default([]),
            }),
          },
          async (args) => {
            given.push(args)
            return {
              content: [],
              structuredContent: {
                environment: { id: "env_1" },
                created: true,
                note: "",
              },
            }
          },
        )
        return server
      },
      { legacy: "stateless" },
    )
    const fixer = claudeSessionsFixer({
      url: "http://sessions:8080/mcp",
      token: "test-token-0123456789",
      fetch: async (input, init) =>
        handler.fetch(new Request(input as string, init)),
    })
    expect(await fixer.status()).toMatchObject({ environments: { repos: 7 } })
    await fixer.makeEnvironment({ ...asked, repos: ["acme/app"] })
    expect(given).toEqual([
      {
        name: asked.name,
        default_hosts: true,
        allowed_hosts: [asked.host],
        repos: ["acme/app"],
      },
    ])
    // The tool alone is no announcement.
    announced = ["environments"]
    expect(await fixer.status()).not.toHaveProperty("environments")
  })
})
