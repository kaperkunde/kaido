import { NotPublicError, publicFetch } from "@kaperkunde/security/net"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"
import type { z } from "zod"

import * as appActions from "@/lib/core/actions/apps"
import {
  executeAction,
  type Action,
  type ActionCtx,
  type AnyAction,
} from "@/lib/core/contracts/action"
import { verifyWithTimestamp } from "@/lib/core/security/hmac"
import { createTestDb, type TestDb } from "@/test/db"
import {
  makeAdmin,
  makeApp,
  makeIssue,
  makeOrg,
  makeReport,
} from "@/test/factories"
import { mcpCall } from "@/test/mcp"

import { verifyApiKey } from "./keys"

vi.mock("@kaperkunde/security/net", async (original) => ({
  ...(await original<object>()),
  publicFetch: vi.fn(),
}))
const fetched = vi.mocked(publicFetch)

describe("app actions", () => {
  let test: TestDb
  let ctx: ActionCtx
  beforeAll(async () => {
    test = await createTestDb()
    const org = await makeOrg(test.db, { slug: "acme" })
    const admin = await makeAdmin(test.db)
    ctx = { db: test.db, admin, orgId: org.id, now: new Date() }
  })
  afterAll(() => test.close())
  beforeEach(() => {
    fetched.mockReset()
  })

  const run = <I extends z.ZodObject, O extends z.ZodObject>(
    action: Action<I, O>,
    input: unknown,
    over: Partial<ActionCtx> = {},
  ) => executeAction(action, { ...ctx, ...over }, input)

  const create = async (name: string) => {
    const created = await run(appActions.createApp, { name })
    if (!created.ok) throw new Error(created.message)
    return created.app.slug
  }

  it("creates an app with the defaults and a sealed secret", async () => {
    const slug = await create("Study Guild")
    expect(slug).toBe("study-guild")
    const found = await run(appActions.getApp, { app: slug })
    expect(found).toMatchObject({
      app: {
        acceptedTrust: ["verified_email", "unverified_email"],
        dedupeLow: 0.78,
        dedupeHigh: 0.92,
        portalEnabled: false,
        portalKeyless: false,
        webhookSecret: "whsec_••••••••••••",
      },
    })
    const row = await test.db.app.findFirstOrThrow({ where: { slug } })
    expect(row.webhookSecretBox).not.toContain("whsec_")
    expect(JSON.stringify(found)).not.toContain(row.webhookSecretBox)
    expect(await run(appActions.listApps, {})).toMatchObject({
      apps: [{ slug, openIssues: 0, repositories: [] }],
    })
  })

  it("validates names, slugs and settings", async () => {
    expect(await run(appActions.createApp, { name: "" })).toMatchObject({
      ok: false,
      field: "name",
    })
    expect(
      await run(appActions.createApp, { name: "New", slug: "new" }),
    ).toMatchObject({ ok: false, field: "slug" })
    const app = await create("Settings")
    expect(
      await run(appActions.createApp, { name: "x", slug: app }),
    ).toMatchObject({ ok: false, code: "CONFLICT" })
    for (const [input, field] of [
      [{ dedupeLow: 0.95 }, "dedupeLow"],
      [{ dedupeHigh: 2 }, "dedupeHigh"],
      [{ webhookUrl: "ftp://example.org" }, "webhookUrl"],
      [{ webhookUrl: "https://a:b@example.org" }, "webhookUrl"],
      [{ acceptedTrust: [] }, "acceptedTrust"],
    ] as const) {
      expect(
        await run(appActions.updateAppSettings, { app, ...input }),
      ).toMatchObject({ ok: false, field })
    }
  })

  it("changes only what is given", async () => {
    const app = await create("Partial")
    await run(appActions.updateAppSettings, {
      app,
      webhookUrl: "https://example.org/hook",
      portalEnabled: true,
    })
    expect(
      await run(appActions.updateAppSettings, {
        app,
        dedupeHigh: 0.9,
      }),
    ).toMatchObject({
      app: {
        dedupeHigh: 0.9,
        webhookUrl: "https://example.org/hook",
        portalEnabled: true,
        acceptedTrust: ["verified_email", "unverified_email"],
      },
    })
    expect(
      await run(appActions.updateAppSettings, { app, webhookUrl: "" }),
    ).toMatchObject({ app: { webhookUrl: null } })
  })

  it("counts reports by channel", async () => {
    const row = await makeApp(test.db, { orgId: ctx.orgId! })
    const issue = await makeIssue(test.db, { appId: row.id })
    await makeReport(test.db, { issueId: issue.id })
    await makeReport(test.db, { issueId: issue.id, channel: "portal" })
    expect(await run(appActions.getApp, { app: row.slug })).toMatchObject({
      app: { reportsLast30Days: { api: 1, portal: 1, forge: 0 } },
    })
  })

  it("keeps another organization out", async () => {
    const app = await create("Mine")
    const other = { orgId: (await makeOrg(test.db)).id }
    for (const [action, input] of [
      [appActions.getApp, { app }],
      [appActions.updateAppSettings, { app, name: "x" }],
      [appActions.rotateWebhookSecret, { app }],
      [appActions.sendTestWebhook, { app }],
      [appActions.listApiKeys, { app }],
      [appActions.createApiKey, { app }],
      [appActions.revokeApiKey, { app, id: "x" }],
      [appActions.getIntegrationInstructions, { app }],
    ]) {
      expect(await run(action as AnyAction, input, other)).toMatchObject({
        ok: false,
        code: "NOT_FOUND",
      })
    }
    expect(await run(appActions.listApps, {}, other)).toMatchObject({
      apps: [],
    })
  })

  it("never shows a key again, and stops it when revoked", async () => {
    const app = await create("Keys")
    const created = await run(appActions.createApiKey, { app })
    if (!created.ok) throw new Error(created.message)
    expect(created.key).toMatch(/^kd_live_/)
    const listed = await run(appActions.listApiKeys, { app })
    expect(JSON.stringify(listed)).not.toContain(created.key)
    const row = await test.db.apiKey.findUniqueOrThrow({
      where: { id: created.id },
    })
    expect(Object.values(row)).not.toContain(created.key)

    expect(await verifyApiKey(test.db, created.key)).toMatchObject({
      app: { slug: app },
    })
    expect(
      (await test.db.apiKey.findUnique({ where: { id: created.id } }))
        ?.lastUsedAt,
    ).not.toBeNull()
    expect(await verifyApiKey(test.db, "kd_live_wrong")).toBeNull()
    expect(await verifyApiKey(test.db, null)).toBeNull()

    expect(
      await run(appActions.revokeApiKey, { app, id: created.id }),
    ).toMatchObject({ ok: true })
    expect(await verifyApiKey(test.db, created.key)).toBeNull()
    expect(
      await run(appActions.revokeApiKey, { app, id: created.id }),
    ).toMatchObject({ ok: false })
  })

  it("signs a test webhook and records the delivery", async () => {
    const app = await create("Hooks")
    expect(await run(appActions.sendTestWebhook, { app })).toMatchObject({
      ok: false,
      field: "webhookUrl",
    })
    await run(appActions.updateAppSettings, {
      app,
      webhookUrl: "https://example.org/hook",
    })
    const rotated = await run(appActions.rotateWebhookSecret, { app })
    if (!rotated.ok) throw new Error(rotated.message)
    fetched.mockResolvedValue(new Response("ok"))
    expect(await run(appActions.sendTestWebhook, { app })).toMatchObject({
      delivered: true,
      httpStatus: 200,
      problem: null,
    })
    const [, init] = fetched.mock.calls[0]!
    const headers = init?.headers as Record<string, string>
    expect(
      verifyWithTimestamp(
        rotated.secret,
        String(init?.body),
        headers["x-kaido-timestamp"],
        headers["x-kaido-signature"],
        { now: ctx.now },
      ),
    ).toBe(true)

    fetched.mockImplementation(async () => {
      throw new NotPublicError("example.org")
    })
    expect(await run(appActions.sendTestWebhook, { app })).toMatchObject({
      delivered: false,
      problem: "That address is not public.",
    })
    expect(await run(appActions.getApp, { app })).toMatchObject({
      app: { lastDelivery: { ok: false, status: null } },
    })
  })

  it("lets an agent wire up a project over MCP", async () => {
    const caller = { db: test.db, admin: ctx.admin }
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await mcpCall(caller, name, {
        organization: "acme",
        ...args,
      })
      expect(result.isError).toBeFalsy()
      return result.structuredContent as Record<string, unknown>
    }
    const steps = await call("get_integration_instructions", {})
    expect(steps).toMatchObject({
      intake: "POST /api/v1/reports",
      keyEnv: "KAIDO_API_KEY",
      openapi: "http://localhost:3000/api/v1/openapi.json",
    })
    expect(JSON.stringify(steps)).not.toContain("kd_live_")
    const keyless = (steps.steps as string[]).find((step) =>
      step.includes("portalKeyless"),
    )
    expect(keyless).toContain("Ask the person first")
    expect(keyless).toContain("anyone on the internet")
    const { app } = (await call("create_app", { name: "Agent app" })) as {
      app: { slug: string }
    }
    const { key } = await call("create_api_key", { app: app.slug })
    expect(await verifyApiKey(test.db, key as string)).toMatchObject({
      app: { slug: "agent-app" },
    })
  })
})
