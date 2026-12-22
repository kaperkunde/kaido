import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { ADMIN_TOKEN_PREFIX, newToken } from "@/lib/core/security/tokens"
import type { Db } from "@/lib/db"

/** Access tokens for agents that cannot sign in with OAuth. */

export async function listAdminTokens(db: Db) {
  const rows = await db.adminToken.findMany({
    orderBy: { createdAt: "desc" },
    include: { user: { select: { email: true } } },
  })
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    admin: row.user.email,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  }))
}

/** Returns the token once. `expiresInDays` 0 means it does not expire. */
export async function createAdminToken(
  db: Db,
  input: { userId: string; name: string; expiresInDays: number; now?: Date },
): Promise<
  Result<{
    id: string
    token: string
    prefix: string
    expiresAt: string | null
  }>
> {
  const now = input.now ?? new Date()
  const { token, hash, prefix } = newToken(ADMIN_TOKEN_PREFIX)
  const expiresAt = input.expiresInDays
    ? new Date(now.getTime() + input.expiresInDays * 24 * 60 * 60 * 1000)
    : null
  const row = await db.adminToken.create({
    data: {
      userId: input.userId,
      name: input.name,
      tokenHash: hash,
      prefix,
      expiresAt,
    },
  })
  return ok({
    id: row.id,
    token,
    prefix,
    expiresAt: expiresAt?.toISOString() ?? null,
  })
}

export async function revokeAdminToken(
  db: Db,
  id: string,
  now = new Date(),
): Promise<Result> {
  const revoked = await db.adminToken.updateMany({
    where: { id, revokedAt: null },
    data: { revokedAt: now },
  })
  return revoked.count
    ? ok()
    : fail("NOT_FOUND", "That token does not exist or is already revoked.")
}
