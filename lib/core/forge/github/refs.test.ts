import { ok } from "@kaperkunde/next-kit"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { fakeServer, type FakeReply, type FakeRequest } from "../test-server"
import { githubAdapter } from "./adapter"

const row = (name: string, own: number, commit: number) => ({
  name,
  associatedPullRequests: { totalCount: own },
  target: {
    oid: `sha-${name}`,
    messageHeadline: "Change",
    committedDate: "2026-12-01T10:00:00Z",
    associatedPullRequests: { totalCount: commit },
  },
})
const page = (nodes: object[], next: string | null = null) => ({
  data: {
    repository: {
      refs: {
        pageInfo: { hasNextPage: next !== null, endCursor: next },
        nodes,
      },
    },
  },
})

describe("GitHub's branches", () => {
  let server: Awaited<ReturnType<typeof fakeServer>>
  let route: (request: FakeRequest) => FakeReply = () => ({})
  beforeAll(async () => {
    server = await fakeServer((request) => route(request))
  })
  afterAll(() => server.close())
  beforeEach(() => {
    server.requests.length = 0
  })
  const forge = () =>
    githubAdapter({
      client: {
        name: "GitHub",
        base: server.base,
        userGiven: false,
        authorization: async () => ok({ value: "Bearer token" }),
      },
      withWorkflows: async () => ok({ client: null }),
      readGrant: async () =>
        ok({ workflows: false, appPage: null, installationPage: null }),
      missing: async () => ok({ missing: [] }),
    })

  it("reads every page, and whether a pull request has the branch or its commit", async () => {
    route = ({ body }) => ({
      body: (body as { variables: { after: string | null } }).variables.after
        ? page([row("c", 0, 1)])
        : page([row("a", 0, 0), row("b", 1, 0)], "next"),
    })
    const read = await forge().listBranches("acme/web")
    expect(
      read.ok && read.branches.map(({ name, inPull }) => [name, inPull]),
    ).toEqual([
      ["a", false],
      ["b", true],
      ["c", true],
    ])
    expect(read).toMatchObject({ truncated: false })
  })

  it("does not take a refused part for no pull request", async () => {
    route = () => ({
      body: { ...page([row("a", 0, 0)]), errors: [{ type: "FORBIDDEN" }] },
    })
    expect(await forge().listBranches("acme/web")).toMatchObject({
      ok: false,
      code: "FORBIDDEN",
    })
  })

  it("says what speaks against deleting one", async () => {
    const use = { protected: true, commit: { sha: "abc" } }
    route = ({ url }) => {
      if (url.includes("/branches/")) return { body: use }
      if (url.includes("/pulls?")) {
        return { body: url.includes("base=") ? [{ number: 1 }] : [] }
      }
      return { body: { default_branch: "main" } }
    }
    expect(await forge().readBranchUse("acme/web", "claude/a")).toEqual({
      ok: true,
      use: { sha: "abc", isDefault: false, isProtected: true, openPull: true },
    })
    expect(server.requests.map(({ url }) => url)).toEqual([
      "/repos/acme/web",
      "/repos/acme/web/pulls?state=open&per_page=1&head=acme%3Aclaude%2Fa",
      "/repos/acme/web/pulls?state=open&per_page=1&base=claude%2Fa",
      "/repos/acme/web/branches/claude%2Fa",
    ])
    route = ({ url }) =>
      url.includes("/branches/")
        ? { status: 404 }
        : { body: url.includes("/pulls?") ? [] : { default_branch: "main" } }
    expect(await forge().readBranchUse("acme/web", "claude/a")).toEqual({
      ok: true,
      use: null,
    })
  })
})
