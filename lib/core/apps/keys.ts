import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { API_KEY_PREFIX, hashToken, newToken } from "@/lib/core/security/tokens"
import type { Db } from "@/lib/db"
import type { ApiKey, App } from "@/lib/generated/prisma/client"

const NO_KEY = "That key does not exist or is revoked."

/** The app an intake API key belongs to, or null. `bearer` is the key itself. */
export async function verifyApiKey(
  db: Db,
  bearer: string | null | undefined,
): Promise<{ app: App; key: ApiKey } | null> {
  if (!bearer?.startsWith(API_KEY_PREFIX)) return null
  const found = await db.apiKey.findUnique({
    where: { keyHash: hashToken(bearer) },
    include: { app: true },
  })
  if (!found || found.revokedAt || found.app.archivedAt) return null
  const { app, ...key } = found
  const now = new Date()
  // Once a minute is enough for "last used", and spares a write per request.
  if (!key.lastUsedAt || now.getTime() - key.lastUsedAt.getTime() > 60_000) {
    await db.apiKey.update({
      where: { id: key.id },
      data: { lastUsedAt: now },
    })
    key.lastUsedAt = now
  }
  return { app, key }
}

export async function listApiKeys(db: Db, appId: string) {
  const rows = await db.apiKey.findMany({
    where: { appId },
    orderBy: { createdAt: "desc" },
  })
  return rows.map((row) => ({
    id: row.id,
    label: row.label,
    prefix: row.prefix,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    trustedAt: row.trustedAt?.toISOString() ?? null,
    trustedBy: row.trustedByName,
  }))
}

/** Returns the key once; only its hash and first characters are stored. */
export async function createApiKey(db: Db, appId: string, label: string) {
  const { token, hash, prefix } = newToken(API_KEY_PREFIX)
  const row = await db.apiKey.create({
    data: { appId, label, keyHash: hash, prefix },
  })
  return { id: row.id, label: row.label, prefix, key: token }
}

/**
 * Lets the key's reports name trusted reporters, from now on. Only a signed-in
 * admin's browser gets here (lib/actions/trust): it is no action in the
 * registry, so no MCP client can call it.
 */
export async function trustApiKey(
  db: Db,
  input: { orgId: string; app: string; id: string; by: string; now: Date },
): Promise<Result> {
  const where = {
    id: input.id,
    revokedAt: null,
    app: { orgId: input.orgId, slug: input.app, archivedAt: null },
  }
  // A second press keeps the first date: a later one would drop what came since.
  await db.apiKey.updateMany({
    where: { ...where, trustedAt: null },
    data: { trustedAt: input.now, trustedByName: input.by },
  })
  return (await db.apiKey.count({ where })) ? ok() : fail("NOT_FOUND", NO_KEY)
}

/** Takes effect at once, also for fixes not yet merged. */
export async function untrustApiKey(
  db: Db,
  appId: string,
  id: string,
): Promise<Result> {
  const { count } = await db.apiKey.updateMany({
    where: { id, appId },
    data: { trustedAt: null, trustedByName: null },
  })
  return count ? ok() : fail("NOT_FOUND", NO_KEY)
}

export async function revokeApiKey(
  db: Db,
  appId: string,
  id: string,
  now = new Date(),
): Promise<Result> {
  const revoked = await db.apiKey.updateMany({
    where: { id, appId, revokedAt: null },
    data: { revokedAt: now },
  })
  return revoked.count
    ? ok()
    : fail("NOT_FOUND", "That key does not exist or is already revoked.")
}
