import { ok } from "@kaperkunde/next-kit"
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest"
import { z } from "zod"

import { defineAction, type AnyAction } from "@/lib/core/contracts/action"
import { createMcpServerFor, toolFor } from "@/lib/core/mcp"
import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin } from "@/test/factories"

import { mended } from "./mending"

const output = z.object({
  rows: z.array(z.object({ id: z.number(), text: z.string().max(5) })),
  one: z
    .union([
      z.object({ kind: z.literal("a"), a: z.string() }),
      z.object({ kind: z.literal("b"), a: z.string(), b: z.string() }),
    ])
    .nullable(),
  names: z.record(z.string(), z.object({ n: z.number() })),
})

const answering = (answer: unknown): AnyAction =>
  defineAction({
    name: "get_rows",
    title: "Get rows",
    description: "Use this when you test.",
    kind: "read",
    input: z.object({}),
    output,
    run: async () => ok(answer as z.output<typeof output>),
  })

const good = {
  rows: [{ id: 1, text: "abc" }],
  one: { kind: "b", a: "a", b: "b" },
  names: { ada: { n: 1 } },
}
const bad = {
  rows: [
    { id: 1, text: "abc", hidden: "secret" },
    { id: 2, text: "😀😀😀😀😀😀", hidden: "secret" },
  ],
  one: { ...good.one, hidden: "secret" },
  names: { ada: { n: 1, hidden: "secret" } },
  hidden: "secret",
}
const schema = toolFor(answering(good)).outputSchema()

let test: TestDb
beforeAll(async () => {
  test = await createTestDb()
})
afterAll(() => test.close())
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {})

/** The answer as a client gets it, checked by the shared package. */
async function served(answer: unknown) {
  const { Client, InMemoryTransport } =
    await import("@modelcontextprotocol/client")
  const server = createMcpServerFor(
    { db: test.db, admin: await makeAdmin(test.db) },
    [answering(answer)],
  )
  const [here, there] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: "test", version: "1" })
  await Promise.all([server.connect(there), client.connect(here)])
  const result = await client.callTool({ name: "get_rows", arguments: {} })
  await client.close()
  return result
}

it("drops unknown keys and cuts long texts in production, and logs where", async () => {
  vi.stubEnv("NODE_ENV", "production")
  const log = quiet()
  const result = await served(bad)
  expect(result.structuredContent).toEqual({
    rows: [
      { id: 1, text: "abc" },
      { id: 2, text: "😀😀😀😀…" },
    ],
    one: good.one,
    names: good.names,
  })
  expect(JSON.stringify(result)).not.toMatch(/secret|hidden/)
  expect(log.mock.calls).toEqual([
    [
      expect.stringContaining("mended"),
      {
        tool: "get_rows",
        dropped: ["rows/*/hidden", "one/hidden", "names/*/hidden", "hidden"],
        cut: ["rows/*/text"],
      },
    ],
  ])
})

it("refuses such an answer anywhere else", async () => {
  quiet()
  const result = await served(bad)
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result)).not.toContain("secret")
})

it("still refuses in production what it cannot mend", async () => {
  vi.stubEnv("NODE_ENV", "production")
  quiet()
  const result = await served({ ...good, rows: [{ id: "one", text: "a" }] })
  expect(result.isError).toBe(true)
})

it("leaves an answer that fits as it is", () => {
  const log = quiet()
  expect(mended("get_rows", schema, good)).toBe(good)
  expect(log).not.toHaveBeenCalled()
})

it("does not compile an action that returns a key its output does not name", () => {
  const spec = {
    name: "get_row",
    title: "Get a row",
    description: "Use this when you test.",
    kind: "read" as const,
    input: z.object({}),
    output: z.object({
      rows: z.array(z.object({ id: z.number() })).nullable(),
    }),
  }
  const row = { id: 1, hidden: "secret" }
  defineAction({ ...spec, run: async () => ok({ rows: [{ id: row.id }] }) })
  // @ts-expect-error `hidden` is not in the output.
  defineAction({ ...spec, run: async () => ok({ rows: [row] }) })
})
