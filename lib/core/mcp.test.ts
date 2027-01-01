import { createHash, randomBytes } from "node:crypto"

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { createTestDb, type TestDb } from "@/test/db"
import { makeAdmin, makeOrg } from "@/test/factories"
import { mcpCall, mcpRequest } from "@/test/mcp"

import { createAdmin, createAuth, ADMIN_SCOPE, type Auth } from "./auth"
import { createMcpDoor } from "./mcp-auth"
import { ADMIN_TOKEN_PREFIX, newToken } from "./security/tokens"

const site = "http://localhost:3000"

describe("the MCP endpoint", () => {
  let test: TestDb
  let auth: Auth
  beforeAll(async () => {
    test = await createTestDb()
    auth = createAuth(test.db)
  })
  afterAll(() => test.close())

  const call = (authorization?: string) =>
    createMcpDoor(test.db, auth).admitWeb(
      new Request(`${site}/mcp`, {
        method: "POST",
        headers: authorization ? { authorization } : {},
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    )

  it("runs an action as a tool", async () => {
    const admin = await makeAdmin(test.db)
    await makeOrg(test.db, { slug: "acme", name: "Acme" })
    const result = await mcpCall({ db: test.db, admin }, "list_organizations")
    expect(result.structuredContent).toMatchObject({
      organizations: [{ slug: "acme", apps: 0 }],
    })
  })

  // Agents look for the words of the task, not for Kaido or a tool's name.
  it("says that issues are filed here, and with which tool", async () => {
    const caller = { db: test.db, admin: await makeAdmin(test.db) }
    const { tools } = (await mcpRequest(caller, "tools/list")) as {
      tools: { name: string; title: string; description: string }[]
    }
    const tool = tools.find(({ name }) => name === "create_request")
    for (const words of ["file an issue", "bug", "feature request"]) {
      expect(tool?.title.toLowerCase()).toContain(words)
      expect(tool?.description).toContain(words)
    }
    expect(tool?.description).toContain("GitHub")

    const { instructions } = await mcpRequest(caller, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    })
    expect(instructions).toContain("issue tracker")
    expect(instructions).toContain("create_request")
  })

  it("refuses an unknown organization", async () => {
    const admin = await makeAdmin(test.db)
    const result = await mcpCall({ db: test.db, admin }, "list_organizations", {
      organization: "nope",
    })
    expect(result.isError).toBe(true)
  })

  it("logs a refused call with its code, and nothing that was sent", async () => {
    const caller = { db: test.db, admin: await makeAdmin(test.db) }
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      await mcpCall(caller, "list_organizations")
      expect(warn).not.toHaveBeenCalled()
      await mcpCall(caller, "list_organizations", { organization: "private" })
      await mcpCall(caller, "decline_access", { ids: "private" })
      const line = (tool: string, code: string) => [
        "[mcp] call refused",
        { tool, code, ms: expect.any(Number) as number },
      ]
      expect(warn.mock.calls).toEqual([
        line("list_organizations", "not_found"),
        line("decline_access", "invalid_arguments"),
      ])
    } finally {
      warn.mockRestore()
    }
  })

  it("logs a call that threw once, with its cause", async () => {
    const admin = await makeAdmin(test.db)
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const cause = new Error("the database is gone")
    const find = vi
      .spyOn(test.db.organization, "findMany")
      .mockRejectedValue(cause)
    try {
      const result = await mcpCall({ db: test.db, admin }, "list_organizations")
      expect(result.isError).toBe(true)
      expect(error.mock.calls).toEqual([
        ["[mcp] tool failed", { tool: "list_organizations", error: cause }],
      ])
      expect(warn).not.toHaveBeenCalled()
    } finally {
      for (const spy of [find, warn, error]) spy.mockRestore()
    }
  })

  it("asks for a sign-in without a token", async () => {
    const admitted = await call()
    expect("response" in admitted && admitted.response.status).toBe(401)
  })

  it("accepts an admin access token until it is revoked", async () => {
    const admin = await makeAdmin(test.db)
    const { token, hash, prefix } = newToken(ADMIN_TOKEN_PREFIX)
    const row = await test.db.adminToken.create({
      data: { name: "CI", userId: admin.id, tokenHash: hash, prefix },
    })
    expect(await call(`Bearer ${token}`)).toMatchObject({
      caller: { clientId: `admin-token:${row.id}` },
    })
    await test.db.adminToken.update({
      where: { id: row.id },
      data: { revokedAt: new Date() },
    })
    expect(await call(`Bearer ${token}`)).toHaveProperty("response")
  })

  it("accepts an OAuth token after consent, until disconnected", async () => {
    await createAdmin(auth, {
      name: "Ada",
      email: "ada@example.org",
      password: "correct horse battery",
      verify: "correct horse battery",
    })
    const redirectUri = "http://127.0.0.1:1234/callback"
    const send = (path: string, init: RequestInit = {}) =>
      auth.handler(new Request(`${site}/api/auth${path}`, init))
    const json = (body: unknown, cookie = "") => ({
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        origin: site,
        cookie,
      },
      body: JSON.stringify(body),
    })

    const client = (await (
      await send(
        "/oauth2/register",
        json({
          client_name: "Agent",
          redirect_uris: [redirectUri],
          token_endpoint_auth_method: "none",
          application_type: "native",
        }),
      )
    ).json()) as { client_id: string }
    const signedIn = await auth.api.signInEmail({
      body: { email: "ada@example.org", password: "correct horse battery" },
      asResponse: true,
    })
    const cookie = signedIn.headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; ")

    const verifier = randomBytes(32).toString("base64url")
    const query = new URLSearchParams({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: redirectUri,
      scope: `offline_access ${ADMIN_SCOPE}`,
      state: "s",
      resource: `${site}/mcp`,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    })
    const authorize = await send(`/oauth2/authorize?${query}`, {
      headers: { cookie },
    })
    const consentAt = new URL(authorize.headers.get("location")!, site)
    expect(consentAt.pathname).toBe("/oauth/consent")

    const consent = (await (
      await send(
        "/oauth2/consent",
        json({ accept: true, oauth_query: consentAt.search.slice(1) }, cookie),
      )
    ).json()) as { url?: string; redirect_uri?: string }
    const code = new URL(consent.url ?? consent.redirect_uri!).searchParams.get(
      "code",
    )!

    const tokens = (await (
      await send("/oauth2/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          client_id: client.client_id,
          redirect_uri: redirectUri,
          code_verifier: verifier,
          resource: `${site}/mcp`,
        }),
      })
    ).json()) as { access_token: string; refresh_token?: string }
    expect(tokens.refresh_token).toBeTruthy()

    expect(await call(`Bearer ${tokens.access_token}`)).toMatchObject({
      caller: { clientId: client.client_id },
    })
    await test.db.oauthConsent.deleteMany()
    expect(await call(`Bearer ${tokens.access_token}`)).toHaveProperty(
      "response",
    )
  })
})
