import {
  createBearerVerifier,
  createDoor,
  jwksVerifier,
} from "@kaperkunde/mcp/next"
import { bearerToken, checkRateLimit } from "@kaperkunde/security"

import { ADMIN_SCOPE, kaidoMcpUrls, type Auth } from "@/lib/core/auth"
import type { McpCaller } from "@/lib/core/mcp"
import { TOKEN_CLIENT } from "@/lib/core/mcp-client"
import { ADMIN_TOKEN_PREFIX, hashToken } from "@/lib/core/security/tokens"
import type { Db } from "@/lib/db"

/**
 * Who may call the MCP endpoint: a signed OAuth access token whose consent
 * still stands, or a hashed admin access token.
 */
export function createMcpDoor(db: Db, auth: Auth) {
  const urls = kaidoMcpUrls()
  const verifyOAuth = createBearerVerifier({
    verifyToken: jwksVerifier({
      jwks: () => auth.api.getJwks(),
      issuer: urls.issuer,
      audience: urls.resource,
    }),
    loadConsent: async (userId, clientId) => {
      const consent = await db.oauthConsent.findFirst({
        where: { userId, clientId },
      })
      return consent?.scopes ?? null
    },
  })

  return createDoor<McpCaller>({
    async verifyBearer(header) {
      const token = bearerToken(header)
      if (!token?.startsWith(ADMIN_TOKEN_PREFIX)) return verifyOAuth(header)
      const row = await db.adminToken.findUnique({
        where: { tokenHash: hashToken(token) },
      })
      const now = new Date()
      if (!row || row.revokedAt || (row.expiresAt && row.expiresAt < now)) {
        return undefined
      }
      await db.adminToken.update({
        where: { id: row.id },
        data: { lastUsedAt: now },
      })
      return {
        userId: row.userId,
        clientId: `${TOKEN_CLIENT}${row.id}`,
        scopes: new Set([ADMIN_SCOPE]),
      }
    },
    async resolve({ userId, clientId, scopes }) {
      const user = await db.user.findUnique({ where: { id: userId } })
      if (!user) return undefined
      if (!scopes.has(ADMIN_SCOPE)) {
        return {
          ok: false,
          status: 403,
          message: "This connection may not administer Kaido.",
        }
      }
      return {
        ok: true,
        caller: {
          db,
          admin: { id: user.id, email: user.email, name: user.name },
          clientId,
        },
        rateKey: user.id,
      }
    },
    resourceMetadataUrl: urls.resourceMetadataUrl,
    scopes: [ADMIN_SCOPE, "offline_access"],
    rateLimit: (key, limit) => checkRateLimit(key, limit),
  })
}
