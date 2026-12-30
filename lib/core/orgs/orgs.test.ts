import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"

import * as orgActions from "@/lib/core/actions/orgs"
import { createAuth, type Auth } from "@/lib/core/auth"
import {
  executeAction,
  type Action,
  type ActionCtx,
} from "@/lib/core/contracts/action"
import { overrides, resetOverrides } from "@/lib/core/overrides"
import { hashToken } from "@/lib/core/security/tokens"
import { createTestDb, type TestDb } from "@/test/db"
import { fakeFixer, useFakes } from "@/test/fakes"
import {
  makeAdmin,
  makeApiKey,
  makeApp,
  makeOrg,
  makeRepo,
} from "@/test/factories"
import type { z } from "zod"

import { acceptInvite, findInvite } from "./admins"

describe("organization and admin actions", () => {
  let test: TestDb
  let auth: Auth
  beforeAll(async () => {
    test = await createTestDb()
    auth = createAuth(test.db)
  })
  afterAll(() => test.close())
  afterEach(resetOverrides)

  async function run<I extends z.ZodObject, O extends z.ZodObject>(
    action: Action<I, O>,
    input: unknown,
    ctx: Partial<ActionCtx> = {},
  ) {
    const admin = ctx.admin ?? (await makeAdmin(test.db))
    return executeAction(
      action,
      { db: test.db, orgId: null, now: new Date(), ...ctx, admin },
      input,
    )
  }

  it("creates organizations with a free slug", async () => {
    const first = await run(orgActions.createOrganization, {
      name: "Acme Tools",
    })
    const second = await run(orgActions.createOrganization, {
      name: "Acme Tools",
    })
    expect(first).toMatchObject({ organization: { slug: "acme-tools" } })
    expect(second).toMatchObject({ organization: { slug: "acme-tools-2" } })
    expect(await run(orgActions.listOrganizations, {})).toMatchObject({
      ok: true,
    })
  })

  it.each([
    ["invite", "INVALID"],
    ["legal", "INVALID"],
    ["Not A Slug", "INVALID"],
    ["acme-tools", "CONFLICT"],
  ])("refuses the slug %s", async (slug, code) => {
    await makeOrg(test.db, { slug: "acme-tools" }).catch(() => {})
    expect(
      await run(orgActions.createOrganization, { name: "X", slug }),
    ).toMatchObject({ ok: false, code, field: "slug" })
  })

  it("never derives a reserved slug", async () => {
    expect(
      await run(orgActions.createOrganization, { name: "Settings" }),
    ).toMatchObject({ organization: { slug: "settings-2" } })
  })

  it("refuses an empty name", async () => {
    expect(
      await run(orgActions.createOrganization, { name: "  " }),
    ).toMatchObject({ ok: false, field: "name" })
  })

  it("updates only the current organization", async () => {
    const org = await makeOrg(test.db)
    const other = await makeOrg(test.db)
    expect(
      await run(
        orgActions.updateOrganization,
        { name: "New name", slug: "new-slug" },
        { orgId: org.id },
      ),
    ).toMatchObject({
      organization: { id: org.id, slug: "new-slug", name: "New name" },
    })
    expect(
      await run(
        orgActions.updateOrganization,
        { slug: other.slug },
        { orgId: org.id },
      ),
    ).toMatchObject({ ok: false, code: "CONFLICT" })
    expect(
      await run(
        orgActions.updateOrganization,
        { slug: "support.example.com" },
        { orgId: org.id },
      ),
    ).toMatchObject({
      ok: false,
      code: "INVALID",
      field: "slug",
      message: expect.stringContaining("web address"),
    })
    expect(
      await run(orgActions.updateOrganization, { name: "X" }),
    ).toMatchObject({ ok: false, code: "INVALID" })
  })

  it("follows the setup steps from the data", async () => {
    expect(await run(orgActions.getSetupProgress, {})).toMatchObject({
      app: null,
      nextStep: 1,
    })
    const org = await makeOrg(test.db)
    const ctx = { orgId: org.id }
    expect(await run(orgActions.getSetupProgress, {}, ctx)).toMatchObject({
      nextStep: 2,
    })
    const app = await makeApp(test.db, { orgId: org.id })
    expect(await run(orgActions.getSetupProgress, {}, ctx)).toMatchObject({
      nextStep: 3,
      fixerSignedIn: null,
    })
    overrides.fixer = fakeFixer()
    await makeRepo(test.db, { appId: app.id, fixingEnabled: false })
    await makeApiKey(test.db, app.id)
    expect(await run(orgActions.getSetupProgress, {}, ctx)).toMatchObject({
      nextStep: 5,
      done: { repository: true, credentials: true, fixing: false },
      fixerSignedIn: true,
    })
    // On from the start: the step is open until somebody can do the fixing.
    await test.db.repo.updateMany({ data: { fixingEnabled: true } })
    expect(await run(orgActions.getSetupProgress, {}, ctx)).toMatchObject({
      nextStep: 6,
      done: { fixing: true },
    })
    const signedOut = fakeFixer()
    signedOut.signedIn = false
    overrides.fixer = signedOut
    expect(await run(orgActions.getSetupProgress, {}, ctx)).toMatchObject({
      nextStep: 5,
      done: { fixing: false },
      fixerSignedIn: false,
    })
    // Another organization's app is not looked at.
    const other = await makeOrg(test.db)
    expect(
      await run(
        orgActions.getSetupProgress,
        { app: app.slug },
        { orgId: other.id },
      ),
    ).toMatchObject({ app: null, nextStep: 2 })
  })

  const password = "correct horse battery"
  const linkToken = (text: string) =>
    new URL(text).searchParams.get("token") ?? ""

  it("invites an admin who accepts once", async () => {
    const fakes = useFakes()
    const by = await makeAdmin(test.db)
    await run(
      orgActions.inviteAdmin,
      { email: "New@Example.org" },
      { admin: by },
    )
    const old = linkToken(fakes.mail[0]!.cta!.url)
    // Inviting again replaces the first link.
    await run(
      orgActions.inviteAdmin,
      { email: "new@example.org" },
      { admin: by },
    )
    const token = linkToken(fakes.mail[1]!.cta!.url)
    expect(await findInvite(test.db, old)).toBeNull()
    const stored = await test.db.adminInvite.findUniqueOrThrow({
      where: { email: "new@example.org" },
    })
    expect(stored.tokenHash).toBe(hashToken(token))
    expect(await run(orgActions.listAdmins, {})).toMatchObject({
      invites: [{ email: "new@example.org", expired: false }],
    })

    const input = { token, name: "Nia", password, verify: password }
    expect(
      await acceptInvite(test.db, auth, { ...input, verify: "different one" }),
    ).toMatchObject({ ok: false, field: "password" })
    expect(await acceptInvite(test.db, auth, input)).toMatchObject({
      ok: true,
    })
    expect(
      await test.db.user.findUnique({ where: { email: "new@example.org" } }),
    ).toMatchObject({ emailVerified: true, name: "Nia" })
    expect(await acceptInvite(test.db, auth, input)).toMatchObject({
      ok: false,
      code: "NOT_FOUND",
    })
    expect(
      await run(orgActions.inviteAdmin, { email: "new@example.org" }),
    ).toMatchObject({ ok: false, code: "CONFLICT" })
  })

  it("refuses an expired or revoked invitation", async () => {
    const fakes = useFakes()
    await run(orgActions.inviteAdmin, { email: "late@example.org" })
    const token = linkToken(fakes.mail[0]!.cta!.url)
    const later = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000)
    expect(await findInvite(test.db, token, later)).toBeNull()
    const { id } = await test.db.adminInvite.findUniqueOrThrow({
      where: { email: "late@example.org" },
    })
    expect(await run(orgActions.revokeAdminInvite, { id })).toMatchObject({
      ok: true,
    })
    expect(await findInvite(test.db, token)).toBeNull()
    expect(await run(orgActions.revokeAdminInvite, { id })).toMatchObject({
      ok: false,
    })
  })

  it("keeps no invitation that could not be mailed", async () => {
    overrides.mail = async () => {
      throw new Error("no server")
    }
    expect(
      await run(orgActions.inviteAdmin, { email: "lost@example.org" }),
    ).toMatchObject({ ok: false, code: "UNAVAILABLE" })
    expect(
      await test.db.adminInvite.count({
        where: { email: "lost@example.org" },
      }),
    ).toBe(0)
    expect(
      await run(orgActions.inviteAdmin, { email: "not-an-address" }),
    ).toMatchObject({ ok: false, field: "email" })
  })

  it("removes an admin and their grants, but never the last", async () => {
    useFakes()
    const keeper = await makeAdmin(test.db)
    const leaver = await makeAdmin(test.db)
    const client = await test.db.oauthClient.create({
      data: { id: "c1", clientId: "c1", redirectUris: "[]" },
    })
    const grant = {
      clientId: client.clientId,
      userId: leaver.id,
      scopes: "[]",
      createdAt: new Date(),
    }
    await test.db.oauthRefreshToken.create({
      data: {
        ...grant,
        id: "r1",
        token: "r1",
        expiresAt: new Date(Date.now() + 1000),
      },
    })
    await test.db.oauthAccessToken.create({
      data: {
        ...grant,
        id: "a1",
        token: "a1",
        refreshId: "r1",
        expiresAt: new Date(Date.now() + 1000),
      },
    })
    await run(
      orgActions.inviteAdmin,
      { email: "friend@example.org" },
      { admin: leaver },
    )
    expect(
      await run(orgActions.removeAdmin, { id: leaver.id }, { admin: keeper }),
    ).toMatchObject({ ok: true })
    expect(await test.db.oauthRefreshToken.count()).toBe(0)
    expect(await test.db.oauthAccessToken.count()).toBe(0)
    expect(
      await test.db.adminInvite.count({
        where: { email: "friend@example.org" },
      }),
    ).toBe(0)
    expect(
      await run(orgActions.removeAdmin, { id: "nobody" }, { admin: keeper }),
    ).toMatchObject({ ok: false, code: "NOT_FOUND" })

    await test.db.user.deleteMany({
      where: {
        id: { not: keeper.id },
        oauthRefreshTokens: { none: {} },
      },
    })
    expect(
      await run(orgActions.removeAdmin, { id: keeper.id }, { admin: keeper }),
    ).toMatchObject({ ok: false, code: "CONFLICT" })
  })

  it("shows an access token once and revokes it", async () => {
    const admin = await makeAdmin(test.db)
    const created = await run(
      orgActions.createAdminToken,
      { name: "CI" },
      { admin },
    )
    if (!created.ok) throw new Error(created.message)
    expect(created.token).toMatch(/^kd_admin_/)
    expect(created.expiresAt).not.toBeNull()
    const listed = await run(orgActions.listAdminTokens, {})
    expect(JSON.stringify(listed)).not.toContain(created.token)
    expect(
      await run(orgActions.revokeAdminToken, { id: created.id }),
    ).toMatchObject({ ok: true })
    expect(
      await run(orgActions.revokeAdminToken, { id: created.id }),
    ).toMatchObject({ ok: false })
    expect(
      await run(orgActions.createAdminToken, {
        name: "x",
        expiresInDays: -1,
      }),
    ).toMatchObject({ ok: false, field: "expiresInDays" })
  })
})
