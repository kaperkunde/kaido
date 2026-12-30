import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { setForgeFetch } from "../http"
import { fakeServer, type FakeReply, type FakeRequest } from "../test-server"
import { forgejoAdapter, forgejoClient } from "./adapter"

const pull = (number: number, extra: object = {}) => ({
  number,
  title: `Change ${number}`,
  user: { login: "sam" },
  created_at: "2026-12-01T10:00:00Z",
  draft: false,
  mergeable: true,
  base: { ref: "main", repo_id: 1 },
  head: { ref: `topic-${number}`, sha: `sha${number}`, repo_id: 1 },
  labels: [{ name: "bug" }],
  ...extra,
})

describe("Forgejo's open pull requests", () => {
  let server: Awaited<ReturnType<typeof fakeServer>>
  let route: (request: FakeRequest) => FakeReply = () => ({})
  beforeAll(async () => {
    server = await fakeServer((request) => route(request))
    // Loopback is not a public address, which publicFetch insists on.
    setForgeFetch((url, init) => fetch(url, init))
  })
  afterAll(async () => {
    setForgeFetch()
    await server.close()
  })
  beforeEach(() => {
    server.requests.length = 0
  })

  const list = () =>
    forgejoAdapter(forgejoClient(server.base, "tok")).listOpenPullRequests(
      "acme/web",
    )

  it("reads every page, and each head's status", async () => {
    const statuses: Record<string, object> = {
      sha1: { state: "failure", total_count: 2 },
      sha2: {
        state: "pending",
        total_count: 1,
        statuses: [{ context: "test", status: "pending" }],
      },
      sha3: { state: "", total_count: 0 },
      sha4: { state: "success", total_count: 1 },
    }
    route = (request) => {
      const sha = /commits\/(\w+)\/status/.exec(request.url)?.[1]
      if (sha) return { body: statuses[sha] }
      if (request.url.includes("page=1")) {
        return {
          body: [
            pull(1, { mergeable: false, body: "Not kept" }),
            pull(2, {
              draft: undefined,
              title: "WIP: two",
              mergeable: false,
              body: "Later.",
            }),
          ],
        }
      }
      if (request.url.includes("page=2")) {
        return {
          body: [
            pull(3, { user: { login: "renovate-bot" } }),
            pull(4, { head: { ref: "f", sha: "sha4", repo_id: 2 } }),
          ],
        }
      }
      return { body: [] }
    }
    const result = await list()
    expect(result.ok && result.pullRequests).toMatchObject([
      { number: 1, checks: "failed", conflicts: true, isBot: false },
      {
        number: 2,
        checks: "running",
        pending: ["test"],
        draft: true,
        body: "Later.",
        conflicts: null,
      },
      { number: 3, checks: "none", isBot: true, ownBranch: true },
      { number: 4, checks: "passed", ownBranch: false },
    ])
    expect(server.requests[0]?.url).toContain("state=open")
  })

  it("keeps the list when a status is refused", async () => {
    route = (request) =>
      request.url.includes("/status")
        ? { status: 403 }
        : { body: request.url.includes("page=1") ? [pull(1)] : [] }
    expect(await list()).toMatchObject({
      ok: true,
      pullRequests: [{ checks: "unknown" }],
    })
  })

  it("returns a refused list", async () => {
    route = () => ({ status: 401 })
    expect(await list()).toMatchObject({ ok: false, code: "UNAUTHORIZED" })
  })
})
