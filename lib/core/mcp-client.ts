import type { Db } from "@/lib/db"

/** Before an access token's id, where an agent that signed in has its own. */
export const TOKEN_CLIENT = "admin-token:"

/** What a person called the access token, or the agent calls itself. */
export async function clientName(
  db: Db,
  clientId: string,
): Promise<string | null> {
  const row = clientId.startsWith(TOKEN_CLIENT)
    ? await db.adminToken.findUnique({
        where: { id: clientId.slice(TOKEN_CLIENT.length) },
        select: { name: true },
      })
    : await db.oauthClient.findUnique({
        where: { clientId },
        select: { name: true },
      })
  return row?.name?.trim().slice(0, 100) || null
}
