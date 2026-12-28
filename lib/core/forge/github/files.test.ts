import { ok } from "@kaperkunde/next-kit"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { fakeServer, type FakeReply, type FakeRequest } from "../test-server"
import { searchGithubFiles } from "./files"

type File = {
  path: string
  text: string | null
  size?: number
  isBinary?: boolean
  isTruncated?: boolean
}

describe("looking for a text in the files on GitHub", () => {
  let server: Awaited<ReturnType<typeof fakeServer>>
  let files: File[] = []
  let submodules: string[] = []
  let truncated = false
  let refused: FakeReply | null = null

  const sha = (i: number) => i.toString(16).padStart(40, "0")
  const route = ({ url, body }: FakeRequest): FakeReply => {
    if (url.includes("/branches/")) return { body: { commit: { sha: "c1" } } }
    if (url.includes("/git/trees/c1?recursive=1")) {
      return {
        body: {
          truncated,
          tree: [
            { path: "src", type: "tree", sha: "d1" },
            ...submodules.map((path) => ({ path, type: "commit", sha: "e1" })),
            ...files.map(({ path, text, size }, i) => ({
              path,
              type: "blob",
              sha: sha(i),
              size: size ?? text?.length ?? 0,
            })),
          ],
        },
      }
    }
    if (refused) return refused
    const { query } = body as { query: string }
    const asked = [...query.matchAll(/(f\d+): object\(oid: "(\w+)"\)/g)]
    return {
      body: {
        data: {
          repository: Object.fromEntries(
            asked.map(([, alias, oid]) => {
              const file = files[parseInt(oid!, 16)]!
              return [
                alias,
                {
                  text: file.text,
                  isBinary: file.isBinary ?? false,
                  isTruncated: file.isTruncated ?? false,
                },
              ]
            }),
          ),
        },
      },
    }
  }

  beforeAll(async () => {
    server = await fakeServer(route)
  })
  afterAll(() => server.close())
  beforeEach(() => {
    server.requests.length = 0
    files = []
    submodules = []
    truncated = false
    refused = null
  })

  const search = (...texts: string[]) =>
    searchGithubFiles(
      {
        name: "GitHub",
        base: server.base,
        userGiven: false,
        authorization: async () => ok({ value: "Bearer token" }),
      },
      "acme/web",
      { branch: "release/1", texts, skip: (path) => path === "package.json" },
    )
  const reads = () => server.requests.filter(({ url }) => url === "/graphql")

  it("finds each text where it stands as a word", async () => {
    files = [
      { path: "package.json", text: '"ws": "1", "@a/b": "1"' },
      { path: "src/a.ts", text: 'const news = 1\nimport x from "ws/lib"\n' },
      { path: "src/b.ts", text: `${"x ".repeat(900)}require("@a/b")` },
      { path: "src/c.ts", text: "news, ws-other" },
    ]
    const result = await search("ws", "@a/b", "gone")
    expect(result).toMatchObject({
      ok: true,
      complete: true,
      found: [
        [{ path: "src/a.ts", lines: 'import x from "ws/lib"' }],
        [{ path: "src/b.ts", lines: expect.stringContaining('"@a/b"') }],
        [],
      ],
    })
    expect(result.ok && result.found[1]![0]!.lines.length).toBeLessThan(201)
    expect(server.requests[0]!.url).toContain("/branches/release%2F1")
  })

  it("reads many files in few requests", async () => {
    files = Array.from({ length: 250 }, (_, i) => ({
      path: `src/${i}.ts`,
      text: i === 249 ? "ssh2" : "none",
    }))
    expect(await search("ssh2")).toMatchObject({
      complete: true,
      found: [[{ path: "src/249.ts" }]],
    })
    expect(reads()).toHaveLength(3)
  })

  it("is not complete where a file could not be read whole", async () => {
    files = [{ path: "a.ts", text: "some", isTruncated: true }]
    expect(await search("ssh2")).toMatchObject({ found: [[]], complete: false })
    files = [{ path: "a.ts", text: null }]
    expect(await search("ssh2")).toMatchObject({ complete: false })
    files = [
      { path: "a.bin", text: null, isBinary: true },
      { path: "logo.png", text: null, size: 90_000_000 },
    ]
    expect(await search("ssh2")).toMatchObject({ complete: true })
  })

  it("is not complete where a submodule was left out", async () => {
    files = [{ path: "a.ts", text: 'import "ws"' }]
    submodules = ["vendor/lib"]
    expect(await search("ws", "ssh2")).toMatchObject({
      found: [[{ path: "a.ts" }], []],
      complete: false,
    })
  })

  it("does not start on more than it can read", async () => {
    files = [{ path: "a.ts", text: "ssh2", size: 30_000_000 }]
    expect(await search("ssh2")).toMatchObject({ code: "TOO_LARGE" })
    files = [{ path: "a.ts", text: "ssh2" }]
    truncated = true
    expect(await search("ssh2")).toMatchObject({ code: "TOO_LARGE" })
    expect(reads()).toEqual([])
  })

  it("returns a refusal, never as nothing found", async () => {
    files = [{ path: "a.ts", text: "ssh2" }]
    refused = { body: { errors: [{ type: "RATE_LIMITED" }] } }
    expect(await search("ssh2")).toMatchObject({ code: "RATE_LIMITED" })
    refused = { status: 502 }
    expect(await search("ssh2")).toMatchObject({ code: "UNAVAILABLE" })
  })
})
