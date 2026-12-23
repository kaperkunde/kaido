import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { API_KEY_PREFIX, hashToken, newToken } from "@/lib/core/security/tokens"
import type { Db } from "@/lib/db"
import type { ApiKey, App } from "@/lib/generated/prisma/client"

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
