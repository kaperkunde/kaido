import { createHmac } from "node:crypto"

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { setForgeFetch } from "../http"
import { KAIDO_MARKER } from "../marker"
import { fakeServer, type FakeReply, type FakeRequest } from "../test-server"
import { forgejoAdapter, forgejoClient } from "./adapter"

const issue = (number: number, extra: object = {}) => ({
  ...extra,
  number,
  title: "Broken",
  body: "It breaks",
  state: "open",
  html_url: `https://forge.example/acme/web/issues/${number}`,
  user: { login: "sam" },
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-02T10:00:00Z",
})

describe("the Forgejo adapter", () => {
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

  const adapter = () => forgejoAdapter(forgejoClient(server.base, "tok"))

  it("lists issues page by page until one is empty", async () => {
    route = (request) => ({
      body: request.url.includes("page=1") ? [issue(1)] : [],
    })
    expect(await adapter().listIssues("acme/web")).toMatchObject({
      issues: [{ number: 1, author: "sam" }],
    })
    expect(server.requests).toHaveLength(2)
    expect(server.requests[0]?.headers.authorization).toBe("token tok")
  })

  it("lists every page of the open issues, without pull requests", async () => {
    route = (request) => ({
      body: request.url.includes("page=1")
        ? [issue(1), issue(2, { pull_request: {} })]
        : request.url.includes("page=2")
          ? [issue(3)]
          : [],
    })
    expect(
      await adapter().listIssues("acme/web", undefined, "open"),
    ).toMatchObject({
      ok: true,
      truncated: false,
      issues: [{ number: 1 }, { number: 3 }],
    })
    expect(server.requests[0]?.url).toContain("state=open")
  })

  it("lists the token's repositories page by page", async () => {
    route = (request) => ({
      body: request.url.endsWith("&page=1")
        ? [{ full_name: "acme/lib", private: true }]
        : [],
    })
    expect(await adapter().listRepositories()).toEqual({
      ok: true,
      truncated: false,
      repositories: [{ fullName: "acme/lib", private: true, archived: false }],
    })
    expect(server.requests[0]?.url).toBe("/api/v1/user/repos?limit=50&page=1")
    expect(server.requests).toHaveLength(2)
  })

  it("says when the list of repositories was cut off", async () => {
    route = () => ({ body: [{ full_name: "acme/lib", private: false }] })
    expect(await adapter().listRepositories()).toMatchObject({
      truncated: true,
    })
    expect(server.requests).toHaveLength(40)
  })

  it("creates, comments and closes", async () => {
    route = (request) =>
      request.url.endsWith("/comments")
        ? { body: { id: 3, created_at: "2026-12-01T00:00:00Z" } }
        : { body: issue(4) }
    const forge = adapter()
    expect(
      await forge.createIssue("acme/web", { title: "T", body: "B" }),
    ).toMatchObject({ issue: { number: 4 } })
    expect(await forge.commentOnIssue("acme/web", 4, "Hi")).toEqual({
      ok: true,
      commentId: "3",
    })
    expect(await forge.closeIssue("acme/web", 4)).toEqual({ ok: true })
    expect(server.requests[1]?.body).toEqual({
      body: `Hi\n\n${KAIDO_MARKER}`,
    })
  })

  it("makes its webhook once, updating it after", async () => {
    route = (request) =>
      request.method === "GET" ? { body: [] } : { body: { id: 11 } }
    const url = "https://kaido.example/hook?connection=c1"
    expect(await adapter().ensureWebhook("acme/web", url, "s")).toEqual({
      ok: true,
      externalId: "11",
    })
    expect(server.requests[1]).toMatchObject({
      method: "POST",
      body: { events: ["issues", "issue_comment"], config: { url } },
    })
    route = (request) =>
      request.method === "GET"
        ? { body: [{ id: 11, config: { url } }] }
        : { body: { id: 11 } }
    await adapter().ensureWebhook("acme/web", url, "s")
    expect(server.requests.at(-1)).toMatchObject({
      method: "PATCH",
      url: "/api/v1/repos/acme/web/hooks/11",
    })
  })

  it("says which access is missing", async () => {
    route = () => ({
      body: {
        default_branch: "main",
        permissions: { pull: true, push: true, admin: false },
      },
    })
    expect(await adapter().verifyAccess("acme/web")).toMatchObject({
      missing: ["webhooks"],
    })
  })

  it("does not fix", async () => {
    expect(await adapter().compare("acme/web", "a", "b")).toMatchObject({
      ok: false,
      code: "UNAVAILABLE",
    })
    expect(server.requests).toHaveLength(0)
  })

  it("accepts its own signature headers and reads events", () => {
    const forge = adapter()
    const hex = createHmac("sha256", "s").update("{}").digest("hex")
    for (const [name, value] of [
      ["x-forgejo-signature", hex],
      ["x-gitea-signature", hex],
      ["x-hub-signature-256", `sha256=${hex}`],
    ] as const) {
      const headers = new Headers({ [name]: value })
      expect(forge.verifyWebhook(headers, "{}", "s")).toBe(true)
      expect(forge.verifyWebhook(headers, "{}", "other")).toBe(false)
    }
    expect(forge.verifyWebhook(new Headers(), "{}", "s")).toBe(false)
    const headers = new Headers({
      "x-gitea-event": "issue_comment",
      "x-gitea-delivery": "d",
    })
    const payload = {
      action: "created",
      issue: issue(2),
      comment: { id: 8, body: "x", created_at: "2026-12-01T00:00:00Z" },
      repository: { full_name: "acme/web" },
    }
    expect(forge.parseWebhook(headers, payload)).toMatchObject({
      type: "issue_comment",
      issueNumber: 2,
    })
    expect(
      forge.parseWebhook(headers, { ...payload, is_pull: true }),
    ).toMatchObject({ type: "issue_comment", issueNumber: 2, pull: true })
  })
})
