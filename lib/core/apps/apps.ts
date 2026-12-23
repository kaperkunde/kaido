import { randomUUID } from "node:crypto"

import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { isUniqueViolation } from "@/lib/core/orgs/organizations"
import { chooseSlug, RESERVED_APP_SLUGS } from "@/lib/core/orgs/slug"
import { secretBox } from "@/lib/core/security/secrets"
import { newSigningSecret } from "@/lib/core/security/hmac"
import type { Db } from "@/lib/db"
import type { App, TrustLevel } from "@/lib/generated/prisma/client"

/** The defaults of boards 03b and 04b. */
export const DEFAULT_ACCEPTED_TRUST: TrustLevel[] = [
  "verified_email",
  "unverified_email",
]
export const DEFAULT_DEDUPE_LOW = 0.78
export const DEFAULT_DEDUPE_HIGH = 0.92

const seal = (appId: string, secret: string) =>
  secretBox(`app-webhook:${appId}`).seal(secret)

const masked = (box: string | null) => (box ? "whsec_••••••••••••" : null)

export async function findOrgApp(
  db: Db,
  orgId: string,
  slug: string,
): Promise<Result<{ app: App }>> {
  const app = await db.app.findUnique({
    where: { orgId_slug: { orgId, slug } },
  })
  return app
    ? ok({ app })
    : fail("NOT_FOUND", `There is no app "${slug}".`, { field: "app" })
}

export async function createApp(
  db: Db,
  orgId: string,
  input: { name: string; slug?: string; acceptedTrust?: TrustLevel[] },
): Promise<Result<{ app: App }>> {
  const taken = await db.app.findMany({
    where: { orgId },
    select: { slug: true },
  })
  const chosen = chooseSlug({
    given: input.slug,
    name: input.name,
    taken: taken.map((row) => row.slug),
    reserved: RESERVED_APP_SLUGS,
    fallback: "app",
  })
  if (!chosen.ok) return chosen
  // The id is made here: the webhook secret is sealed for it.
  const id = randomUUID()
  try {
    const app = await db.app.create({
      data: {
        id,
        orgId,
        name: input.name,
        slug: chosen.slug,
        acceptedTrust: input.acceptedTrust ?? DEFAULT_ACCEPTED_TRUST,
        dedupeLow: DEFAULT_DEDUPE_LOW,
        dedupeHigh: DEFAULT_DEDUPE_HIGH,
        webhookSecretBox: seal(id, newSigningSecret()),
      },
    })
    return ok({ app })
  } catch (error) {
    if (isUniqueViolation(error)) {
      return fail("CONFLICT", "That name is already used.", { field: "slug" })
    }
    throw error
  }
}

export type AppSettings = {
  name?: string
  acceptedTrust?: TrustLevel[]
  dedupeLow?: number
  dedupeHigh?: number
  /** Empty removes it. */
  webhookUrl?: string
  portalEnabled?: boolean
  portalAskEmail?: boolean
  portalRequireConfirmation?: boolean
  pushIssuesToForge?: boolean
}

/** Why a webhook URL will not do, or null. Where it points is checked on send. */
export function webhookUrlProblem(value: string): string | null {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return "Give a full URL, like https://example.com/hook."
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return "The URL must start with https:// or http://."
  }
  if (url.username || url.password) {
    return "Leave names and passwords out of the URL."
  }
  return null
}

export async function updateAppSettings(
  db: Db,
  app: App,
  input: AppSettings,
): Promise<Result<{ app: App }>> {
  const low = input.dedupeLow ?? app.dedupeLow
  const high = input.dedupeHigh ?? app.dedupeHigh
  if (low >= high) {
    return fail(
      "INVALID",
      "Maybe-duplicate must be lower than the auto-merge value.",
      { field: "dedupeLow" },
    )
  }
  const { webhookUrl, ...rest } = input
  if (webhookUrl) {
    const problem = webhookUrlProblem(webhookUrl)
    if (problem) return fail("INVALID", problem, { field: "webhookUrl" })
  }
  const updated = await db.app.update({
    where: { id: app.id },
    data: {
      ...rest,
      ...(rest.acceptedTrust
        ? { acceptedTrust: [...new Set(rest.acceptedTrust)] }
        : {}),
      ...(webhookUrl === undefined ? {} : { webhookUrl: webhookUrl || null }),
    },
  })
  return ok({ app: updated })
}

/** The new secret, readable this once. */
export async function rotateWebhookSecret(db: Db, app: App): Promise<string> {
  const secret = newSigningSecret()
  await db.app.update({
    where: { id: app.id },
    data: { webhookSecretBox: seal(app.id, secret) },
  })
  return secret
}

export async function listApps(db: Db, orgId: string) {
  const rows = await db.app.findMany({
    where: { orgId },
    orderBy: { createdAt: "asc" },
    include: {
      repos: {
        orderBy: [{ createdAt: "asc" }, { repoId: "asc" }],
        include: {
          repo: { include: { connection: { select: { provider: true } } } },
        },
      },
      _count: {
        select: {
          issues: {
            where: { status: { not: "closed" }, appUndecided: false },
          },
        },
      },
    },
  })
  return rows.map((app) => ({
    slug: app.slug,
    name: app.name,
    openIssues: app._count.issues,
    acceptedTrust: app.acceptedTrust,
    portalEnabled: app.portalEnabled,
    repositories: app.repos.map(({ repo }) => ({
      fullName: repo.fullName,
      provider: repo.connection.provider,
      fixingEnabled: repo.fixingEnabled,
    })),
  }))
}

/** An app's settings. Never a secret: the webhook secret is only masked. */
export async function appDetail(db: Db, app: App, now = new Date()) {
  const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
  const [delivery, channels] = await Promise.all([
    db.webhookDelivery.findUnique({ where: { appId: app.id } }),
    db.report.groupBy({
      by: ["channel"],
      where: { appId: app.id, createdAt: { gte: since } },
      _count: true,
    }),
  ])
  const count = (channel: string) =>
    channels.find((row) => row.channel === channel)?._count ?? 0
  return {
    id: app.id,
    slug: app.slug,
    name: app.name,
    acceptedTrust: app.acceptedTrust,
    dedupeLow: app.dedupeLow,
    dedupeHigh: app.dedupeHigh,
    webhookUrl: app.webhookUrl,
    webhookSecret: masked(app.webhookSecretBox),
    lastDelivery: delivery
      ? {
          ok: delivery.ok,
          status: delivery.status,
          error: delivery.error,
          deliveredAt: delivery.deliveredAt.toISOString(),
        }
      : null,
    portalEnabled: app.portalEnabled,
    portalAskEmail: app.portalAskEmail,
    portalRequireConfirmation: app.portalRequireConfirmation,
    pushIssuesToForge: app.pushIssuesToForge,
    reportsLast30Days: {
      api: count("api"),
      forge: count("forge"),
      portal: count("portal"),
      monitor: count("monitor"),
    },
  }
}
