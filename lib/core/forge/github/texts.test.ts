import { ok } from "@kaperkunde/next-kit"
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"

import { fakeServer, type FakeReply, type FakeRequest } from "../test-server"
import { readGithubTexts } from "./texts"

const FOLDER = ".github/workflows"
const blob = (text: string | null, more = {}) => ({
  text,
  isBinary: false,
  isTruncated: false,
  ...more,
})
const entry = (name: string, object: unknown, type = "blob") => ({
  name,
  type,
  object,
})

let server: Awaited<ReturnType<typeof fakeServer>>
let objects: Record<string, unknown> = {}
let refused: FakeReply | null = null

beforeAll(async () => {
  server = await fakeServer(({ url, body }: FakeRequest): FakeReply => {
    if (url.includes("/compare/")) {
      return { body: { merge_base_commit: { sha: "fork" } } }
    }
    if (refused) return refused
    const { variables } = body as { variables: Record<string, string> }
    const { owner: _owner, name: _name, ...asked } = variables
    return {
      body: {
        data: {
          repository: Object.fromEntries(
            Object.entries(asked).map(([key, at]) => [
              key,
              objects[at] ?? null,
            ]),
          ),
        },
      },
    }
  })
})
afterAll(() => server.close())
beforeEach(() => {
  server.requests.length = 0
  objects = {}
  refused = null
})

const read = (...paths: string[]) =>
  readGithubTexts(
    {
      name: "GitHub",
      base: server.base,
      userGiven: false,
      authorization: async () => ok({ value: "Bearer token" }),
    },
    "acme/web",
    { base: "release/1", head: "c2", paths },
  )

it("reads files and folders where the branch began and as they are", async () => {
  objects = {
    [`fork:${FOLDER}`]: {
      entries: [entry("ci.yml", blob("a")), entry("old.yml", blob("b"))],
    },
    [`c2:${FOLDER}`]: {
      entries: [entry("ci.yml", blob("c")), entry("sub", {}, "tree")],
    },
    "c2:run.sh": blob("d"),
  }
  expect(await read(FOLDER, "run.sh", "gone")).toEqual({
    ok: true,
    files: [
      { path: `${FOLDER}/ci.yml`, before: "a", after: "c", complete: true },
      { path: `${FOLDER}/old.yml`, before: "b", after: null, complete: true },
      { path: "run.sh", before: null, after: "d", complete: true },
    ],
  })
  expect(server.requests[0]!.url).toContain("/compare/release/1...c2")
})

it("says where a file could not be read whole", async () => {
  objects = {
    "fork:a": blob("a"),
    "c2:a": blob("a", { isTruncated: true }),
    "c2:b": blob(null, { isBinary: true }),
  }
  expect(await read("a", "b")).toMatchObject({
    files: [
      { path: "a", before: "a", after: null, complete: false },
      { path: "b", complete: false },
    ],
  })
})

it("asks for many in a few requests, and returns a refusal", async () => {
  const many = Array.from({ length: 30 }, (_, i) => `f${i}`)
  expect(await read(...many)).toMatchObject({ ok: true, files: [] })
  expect(server.requests).toHaveLength(3)
  refused = { body: { errors: [{ type: "RATE_LIMITED" }] } }
  expect(await read("a")).toMatchObject({ code: "RATE_LIMITED" })
})
