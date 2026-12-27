import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { createTestDb, type TestDb } from "@/test/db"
import { useFakes, resetOverrides } from "@/test/fakes"

import { createAdmin, createAuth } from "./auth"

// Proof (a): Better Auth, its Prisma adapter and the MCP preset on Postgres.

describe("admin sign-in", () => {
  let test: TestDb
  beforeAll(async () => {
    test = await createTestDb()
  })
  afterAll(async () => {
    resetOverrides()
    await test.close()
  })

  const account = {
    name: "Ada",
    email: "ada@example.org",
    password: "correct horse battery",
    verify: "correct horse battery",
  }

  const post = (path: string, body: unknown, cookie?: string) =>
    new Request(`http://localhost:3000/api/auth${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    })

  it("creates the first admin, signs in and reads the session", async () => {
    const auth = createAuth(test.db)
    expect(await createAdmin(auth, account)).toEqual({ ok: true })

    const response = await auth.handler(
      post("/sign-in/email", {
        email: account.email,
        password: account.password,
      }),
    )
    expect(response.status).toBe(200)
    const cookie = response.headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; ")
    const session = await auth.api.getSession({
      headers: new Headers({ cookie }),
    })
    expect(session?.user.email).toBe(account.email)
  })

  it("lets nobody sign themselves up", async () => {
    const auth = createAuth(test.db)
    const response = await auth.handler(
      post("/sign-up/email", { ...account, email: "eve@example.org" }),
    )
    expect(response.status).toBe(404)
  })

  it("mails a sign-in link to admins only", async () => {
    const { mail } = useFakes()
    const auth = createAuth(test.db)
    for (const email of [account.email, "nobody@example.org"]) {
      await auth.api.signInMagicLink({
        body: { email },
        headers: new Headers(),
      })
      // Only through Kaido's form, which limits how often.
      const response = await auth.handler(
        post("/sign-in/magic-link", { email }),
      )
      expect(response.status).toBe(404)
    }
    expect(mail.map((message) => message.to)).toEqual([account.email])
  })

  it("serves the OAuth discovery documents and a key set", async () => {
    const auth = createAuth(test.db)
    for (const path of [
      "/.well-known/oauth-authorization-server",
      "/.well-known/oauth-protected-resource/mcp",
    ]) {
      const response = await auth.handler(
        new Request(`http://localhost:3000${path}`),
      )
      expect(response.status, path).toBe(200)
    }
    expect((await auth.api.getJwks()).keys.length).toBeGreaterThan(0)
  })

  it("registers an OAuth client dynamically", async () => {
    const auth = createAuth(test.db)
    const response = await auth.handler(
      post("/oauth2/register", {
        client_name: "Agent",
        redirect_uris: ["http://127.0.0.1:1234/callback"],
        token_endpoint_auth_method: "none",
        application_type: "native",
      }),
    )
    expect(await response.clone().text()).toContain("client_id")
    expect(response.status).toBeLessThan(300)
    expect(await test.db.oauthClient.count()).toBe(1)
  })
})
