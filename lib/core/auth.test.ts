import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { createTestDb, migrationSql, type TestDb } from "@/test/db"
import { useFakes, resetOverrides } from "@/test/fakes"

import { changePassword, createAdmin, createAuth, hasPassword } from "./auth"

// Proof (a): Better Auth, its Prisma adapter and the MCP preset on Postgres.

describe("admin sign-in", () => {
  let test: TestDb
  let mail: ReturnType<typeof useFakes>["mail"]
  beforeAll(async () => {
    test = await createTestDb()
  })
  beforeEach(() => {
    mail = useFakes().mail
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

    const { email, password } = account
    const response = await auth.api.signInEmail({
      body: { email, password },
      asResponse: true,
    })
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

  it("takes passwords through Kaido's forms only", async () => {
    const auth = createAuth(test.db)
    const { email, password } = account
    const [signIn, change] = [
      await auth.handler(post("/sign-in/email", { email, password })),
      await auth.handler(
        post("/change-password", {
          currentPassword: password,
          newPassword: "another long password",
        }),
      ),
    ]
    expect([signIn.status, change.status]).toEqual([404, 404])
  })

  it("mails a sign-in link to admins only", async () => {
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

  const cookieOf = (response: Response) =>
    response.headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; ")
  const byPassword = (password: string, email = account.email) =>
    createAuth(test.db).api.signInEmail({
      body: { email, password },
      asResponse: true,
    })
  async function byLink(email = account.email) {
    const auth = createAuth(test.db)
    await auth.api.signInMagicLink({ body: { email }, headers: new Headers() })
    const response = await auth.handler(new Request(mail.at(-1)!.cta!.url))
    return new Headers({ cookie: cookieOf(response) })
  }
  const sessionOf = (headers: Headers) =>
    createAuth(test.db).api.getSession({ headers })

  it("keeps a new admin's password after their first link", async () => {
    expect((await sessionOf(await byLink()))?.user.email).toBe(account.email)
    expect((await byPassword(account.password)).status).toBe(200)
  })

  it("keeps an existing admin's password once migrated", async () => {
    const old = { ...account, email: "old@example.org" }
    await createAdmin(createAuth(test.db), old)
    await test.db.user.update({
      where: { email: old.email },
      data: { emailVerified: false },
    })
    const migration = (await migrationSql()).find(({ name }) =>
      name.endsWith("_admins_verified"),
    )
    await test.pg.exec(migration!.sql)
    expect(await sessionOf(await byLink(old.email))).not.toBeNull()
    expect((await byPassword(old.password, old.email)).status).toBe(200)
  })

  it("changes a password and ends the other sessions", async () => {
    const auth = createAuth(test.db)
    const [here, there] = [await byLink(), await byLink()]
    const { user } = (await sessionOf(here))!
    const input = {
      userId: user.id,
      current: "not my password",
      password: "a new long password",
      verify: "a new long password",
      headers: here,
    }
    expect(await changePassword(test.db, auth, input)).toMatchObject({
      ok: false,
      field: "current",
    })
    expect(await sessionOf(there)).not.toBeNull()
    expect(
      await changePassword(test.db, auth, {
        ...input,
        current: account.password,
      }),
    ).toMatchObject({ ok: true })
    expect(await sessionOf(here)).not.toBeNull()
    expect(await sessionOf(there)).toBeNull()
    expect((await byPassword(account.password)).status).toBe(401)
    expect((await byPassword(input.password)).status).toBe(200)
  })

  it("lets an admin whose password was deleted set one", async () => {
    const auth = createAuth(test.db)
    const [here, there] = [await byLink(), await byLink()]
    const { user } = (await sessionOf(here))!
    await test.db.account.deleteMany({ where: { userId: user.id } })
    expect(await hasPassword(test.db, user.id)).toBe(false)
    expect(
      await changePassword(test.db, auth, {
        userId: user.id,
        current: "",
        password: account.password,
        verify: account.password,
        headers: here,
      }),
    ).toMatchObject({ ok: true })
    expect(await hasPassword(test.db, user.id)).toBe(true)
    expect(await sessionOf(here)).not.toBeNull()
    expect(await sessionOf(there)).toBeNull()
    expect((await byPassword(account.password)).status).toBe(200)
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
