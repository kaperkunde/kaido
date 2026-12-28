import { fail, ok, type Result } from "@kaperkunde/next-kit"
import { z } from "zod"

import * as keys from "@/lib/core/apps/keys"
import * as apps from "@/lib/core/apps/apps"
import { integrationInstructions } from "@/lib/core/apps/integration"
import { deliverWebhook } from "@/lib/core/apps/webhook"
import {
  defineAction,
  requireOrg,
  type ActionCtx,
  type AnyAction,
} from "@/lib/core/contracts/action"
import { SLUG_MAX } from "@/lib/core/orgs/slug"
import type { App } from "@/lib/generated/prisma/client"
import { removalStrings } from "@/lib/strings/admin"

const app = z.string().min(1).describe("The app's slug.")
const trust = z.enum([
  "verified_email",
  "unverified_email",
  "anonymous",
  "forge_account",
])
const acceptedTrust = z
  .array(trust)
  .min(1, "Accept at least one kind of reporter.")
const threshold = z.coerce.number().min(0.5).max(1)
const channelCounts = z.object({
  api: z.number().int(),
  forge: z.number().int(),
  portal: z.number().int(),
  monitor: z.number().int(),
})

const detail = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  archivedAt: z.string().nullable(),
  /** What remove_app would do now. */
  removal: z.enum(["delete", "archive"]),
  acceptedTrust: z.array(trust),
  dedupeLow: z.number(),
  dedupeHigh: z.number(),
  webhookUrl: z.string().nullable(),
  webhookSecret: z.string().nullable(),
  lastDelivery: z
    .object({
      ok: z.boolean(),
      status: z.number().int().nullable(),
      error: z.string().nullable(),
      deliveredAt: z.string(),
    })
    .nullable(),
  portalEnabled: z.boolean(),
  portalAskEmail: z.boolean(),
  portalRequireConfirmation: z.boolean(),
  portalKeyless: z.boolean(),
  pushIssuesToForge: z.boolean(),
  reportsLast30Days: channelCounts,
})

/** The app named in the input, inside the current organization. */
async function anyApp(
  ctx: ActionCtx,
  slug: string,
): Promise<Result<{ app: App }>> {
  const org = await requireOrg(ctx)
  if (!org.ok) return org
  return apps.findOrgApp(ctx.db, org.orgId, slug)
}

/** The same, for what an archived app has no use for. */
async function inApp(
  ctx: ActionCtx,
  slug: string,
): Promise<Result<{ app: App }>> {
  const found = await anyApp(ctx, slug)
  return found.ok && found.app.archivedAt
    ? fail("CONFLICT", removalStrings.archivedFirst(found.app.name), {
        field: "app",
      })
    : found
}

export const listApps = defineAction({
  name: "list_apps",
  title: "List apps",
  description:
    "Use this when you need the organization's apps, their repositories and open issue counts.",
  kind: "read",
  input: z.object({
    archived: z
      .boolean()
      .default(false)
      .describe("True: the archived apps, instead of those in use."),
  }),
  output: z.object({
    apps: z.array(
      z.object({
        slug: z.string(),
        name: z.string(),
        openIssues: z.number().int(),
        acceptedTrust: z.array(trust),
        portalEnabled: z.boolean(),
        repositories: z.array(
          z.object({
            fullName: z.string(),
            provider: z.enum(["github", "forgejo"]),
            fixingEnabled: z.boolean(),
          }),
        ),
      }),
    ),
  }),
  async run(ctx, input) {
    const org = await requireOrg(ctx)
    if (!org.ok) return org
    return ok({ apps: await apps.listApps(ctx.db, org.orgId, input.archived) })
  },
})

export const getApp = defineAction({
  name: "get_app",
  title: "Get app",
  description:
    "Use this when you need one app's settings, webhook status and report counts.",
  kind: "read",
  input: z.object({ app }),
  output: z.object({ app: detail }),
  async run(ctx, input) {
    const found = await anyApp(ctx, input.app)
    if (!found.ok) return found
    return ok({ app: await apps.appDetail(ctx.db, found.app, ctx.now) })
  },
})

export const createApp = defineAction({
  name: "create_app",
  title: "Create app",
  description:
    "Use this when a product should start sending reports here. Creates an app in the organization.",
  kind: "write",
  input: z.object({
    name: z
      .string()
      .trim()
      .min(1, "Give it a name.")
      .max(80)
      .describe("The app's name."),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .max(SLUG_MAX)
      .optional()
      .describe("Used in links. Made from the name when left out."),
    acceptedTrust: acceptedTrust
      .optional()
      .describe("Who may report. Verified and unverified email by default."),
  }),
  output: z.object({ app: z.object({ slug: z.string(), name: z.string() }) }),
  async run(ctx, input) {
    const org = await requireOrg(ctx)
    if (!org.ok) return org
    const created = await apps.createApp(ctx.db, org.orgId, input)
    if (!created.ok) return created
    return ok({ app: { slug: created.app.slug, name: created.app.name } })
  },
})

export const updateAppSettings = defineAction({
  name: "update_app_settings",
  title: "Update app settings",
  description:
    "Use this when an app's accepted reporters, duplicate thresholds, webhook URL, portal or issue push switch should change. Only what is given changes.",
  kind: "write",
  idempotent: true,
  input: z.object({
    app,
    name: z
      .string()
      .trim()
      .min(1, "Give it a name.")
      .max(80)
      .optional()
      .describe("The app's name."),
    acceptedTrust: acceptedTrust
      .optional()
      .describe("Which reporters are accepted."),
    dedupeLow: threshold
      .optional()
      .describe("From this similarity a report is a maybe-duplicate."),
    dedupeHigh: threshold
      .optional()
      .describe("From this similarity a report is merged by itself."),
    webhookUrl: z
      .string()
      .trim()
      .max(2000)
      .optional()
      .describe("Where signed notifications go. Empty removes it."),
    portalEnabled: z
      .boolean()
      .optional()
      .describe("Anyone can file an issue on the public portal."),
    portalAskEmail: z
      .boolean()
      .optional()
      .describe("The portal asks for an email address."),
    portalRequireConfirmation: z
      .boolean()
      .optional()
      .describe("A portal report waits until its address is confirmed."),
    portalKeyless: z
      .boolean()
      .optional()
      .describe(
        "While the portal is on, anyone can also send reports through the API without a key, for software that people run themselves.",
      ),
    pushIssuesToForge: z
      .boolean()
      .optional()
      .describe("New issues are also created on its repository."),
  }),
  output: z.object({ app: detail }),
  async run(ctx, { app: slug, ...settings }) {
    const found = await inApp(ctx, slug)
    if (!found.ok) return found
    const updated = await apps.updateAppSettings(ctx.db, found.app, settings)
    if (!updated.ok) return updated
    return ok({ app: await apps.appDetail(ctx.db, updated.app, ctx.now) })
  },
})

export const removeApp = defineAction({
  name: "remove_app",
  title: "Remove app",
  description:
    "Use this when an app should go, such as one added by mistake. Without issues or reports it is deleted for good, with its keys and repository links; the repositories stay. Otherwise it is archived: its portal closes, its keys stop working, its issues stay readable, and restore_app brings it back. get_app says which under removal. Ask the person first, by the app's name.",
  kind: "write",
  destructive: true,
  input: z.object({ app }),
  output: z.object({ outcome: z.enum(["deleted", "archived"]) }),
  async run(ctx, input) {
    const found = await anyApp(ctx, input.app)
    if (!found.ok) return found
    return apps.removeApp(ctx.db, found.app, ctx.now)
  },
})

export const restoreApp = defineAction({
  name: "restore_app",
  title: "Bring back app",
  description:
    "Use this when an archived app should be used again, as it was: its keys, portal, settings and repositories. list_apps with archived lists them.",
  kind: "write",
  idempotent: true,
  input: z.object({ app }),
  output: z.object({ done: z.boolean() }),
  async run(ctx, input) {
    const found = await anyApp(ctx, input.app)
    if (!found.ok) return found
    await apps.restoreApp(ctx.db, found.app)
    return ok({ done: true })
  },
})

export const rotateWebhookSecret = defineAction({
  name: "rotate_webhook_secret",
  title: "Rotate webhook secret",
  description:
    "Use this when you need an app's webhook signing secret. Makes a new one, shown once; the old one stops working.",
  kind: "write",
  destructive: true,
  input: z.object({ app }),
  output: z.object({ secret: z.string() }),
  async run(ctx, input) {
    const found = await inApp(ctx, input.app)
    if (!found.ok) return found
    return ok({ secret: await apps.rotateWebhookSecret(ctx.db, found.app) })
  },
})

export const sendTestWebhook = defineAction({
  name: "send_test_webhook",
  title: "Send test webhook",
  description:
    "Use this when you want to check that an app's webhook URL receives signed calls.",
  kind: "write",
  openWorld: true,
  input: z.object({ app }),
  // Not `status` or `error`: a form's state uses those names.
  output: z.object({
    delivered: z.boolean(),
    httpStatus: z.number().int().nullable(),
    problem: z.string().nullable(),
  }),
  async run(ctx, input) {
    const found = await inApp(ctx, input.app)
    if (!found.ok) return found
    if (!found.app.webhookUrl) {
      return fail("INVALID", "Set a webhook URL first.", {
        field: "webhookUrl",
      })
    }
    const sent = await deliverWebhook(
      ctx.db,
      found.app,
      { event: "test", app: found.app.slug, sentAt: ctx.now.toISOString() },
      ctx.now,
    )
    return ok({
      delivered: sent.delivered,
      httpStatus: sent.status,
      problem: sent.error,
    })
  },
})

export const listApiKeys = defineAction({
  name: "list_api_keys",
  title: "List API keys",
  description:
    "Use this when you need an app's intake API keys, by their first characters.",
  kind: "read",
  input: z.object({ app }),
  output: z.object({
    keys: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        prefix: z.string(),
        createdAt: z.string(),
        lastUsedAt: z.string().nullable(),
        revokedAt: z.string().nullable(),
        /** Since when it may say that a reporter is trusted. */
        trustedAt: z.string().nullable(),
        trustedBy: z.string().nullable(),
      }),
    ),
  }),
  async run(ctx, input) {
    const found = await anyApp(ctx, input.app)
    if (!found.ok) return found
    return ok({ keys: await keys.listApiKeys(ctx.db, found.app.id) })
  },
})

export const createApiKey = defineAction({
  name: "create_api_key",
  title: "Create API key",
  description:
    "Use this when an app needs a key to send reports. The key is shown once; keep it server-side.",
  kind: "write",
  input: z.object({
    app,
    label: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .default("Production")
      .describe("Where the key is used."),
  }),
  output: z.object({
    id: z.string(),
    label: z.string(),
    prefix: z.string(),
    key: z.string(),
  }),
  async run(ctx, input) {
    const found = await inApp(ctx, input.app)
    if (!found.ok) return found
    return ok(await keys.createApiKey(ctx.db, found.app.id, input.label))
  },
})

export const revokeApiKey = defineAction({
  name: "revoke_api_key",
  title: "Revoke API key",
  description: "Use this when an intake API key should stop working, for good.",
  kind: "write",
  destructive: true,
  input: z.object({
    app,
    id: z.string().min(1).describe("The key's id, from list_api_keys."),
  }),
  output: z.object({ done: z.boolean() }),
  async run(ctx, input) {
    const found = await anyApp(ctx, input.app)
    if (!found.ok) return found
    const revoked = await keys.revokeApiKey(
      ctx.db,
      found.app.id,
      input.id,
      ctx.now,
    )
    return revoked.ok ? ok({ done: true }) : revoked
  },
})

export const untrustApiKey = defineAction({
  name: "untrust_api_key",
  title: "Stop an API key from vouching",
  description:
    "Use this when reports sent with an intake API key should no longer be able to name trusted reporters. It takes effect at once, also for fixes not yet merged; the key goes on working. Only an admin in the browser can allow it, on the app's API keys page.",
  kind: "write",
  idempotent: true,
  input: z.object({
    app,
    id: z.string().min(1).describe("The key's id, from list_api_keys."),
  }),
  output: z.object({ done: z.boolean() }),
  async run(ctx, input) {
    const found = await anyApp(ctx, input.app)
    if (!found.ok) return found
    const done = await keys.untrustApiKey(ctx.db, found.app.id, input.id)
    return done.ok ? ok({ done: true }) : done
  },
})

export const getIntegrationInstructions = defineAction({
  name: "get_integration_instructions",
  title: "Get integration instructions",
  description:
    "Use this when you are wiring a project to Kaido: the intake API, the environment variable for the key, a sample feedback widget and the steps.",
  kind: "read",
  input: z.object({
    app: z
      .string()
      .optional()
      .describe("App slug, when the app already exists."),
  }),
  output: z.object({
    openapi: z.string(),
    intake: z.string(),
    intakeUrl: z.string(),
    keyEnv: z.string(),
    widget: z.string(),
    steps: z.array(z.string()),
  }),
  async run(ctx, input) {
    if (input.app) {
      const found = await inApp(ctx, input.app)
      if (!found.ok) return found
    }
    return ok(integrationInstructions(input.app))
  },
})

export const actions: AnyAction[] = [
  listApps,
  getApp,
  createApp,
  updateAppSettings,
  removeApp,
  restoreApp,
  rotateWebhookSecret,
  sendTestWebhook,
  listApiKeys,
  createApiKey,
  revokeApiKey,
  untrustApiKey,
  getIntegrationInstructions,
]
