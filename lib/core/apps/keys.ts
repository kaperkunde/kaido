import { hashToken } from "@/lib/core/security/tokens"
import type { Db } from "@/lib/db"
import type { ApiKey, App } from "@/lib/generated/prisma/client"

/** The app an intake API key belongs to, or null. `bearer` is the key itself. */
export async function verifyApiKey(
  db: Db,
  bearer: string | null | undefined,
): Promise<{ app: App; key: ApiKey } | null> {
  // TODO(seam:admin)
  if (!bearer) return null
  const found = await db.apiKey.findUnique({
    where: { keyHash: hashToken(bearer) },
    include: { app: true },
  })
  if (!found || found.revokedAt) return null
  const { app, ...key } = found
  await db.apiKey.update({
    where: { id: key.id },
    data: { lastUsedAt: new Date() },
  })
  return { app, key }
}
