import { mcpUrls, validatePassword, type McpUrls } from "@kaperkunde/auth"
import { mcpAuthPreset } from "@kaperkunde/auth/preset"
import { fail, ok, type Result } from "@kaperkunde/next-kit"
import { betterAuth, type BetterAuthPlugin } from "better-auth"
import { prismaAdapter } from "better-auth/adapters/prisma"
import { magicLink } from "better-auth/plugins"

import { sendMail } from "@/lib/core/mail"
import { paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import { env } from "@/lib/env"

/** The one OAuth scope of the admin MCP. */
export const ADMIN_SCOPE = "kaido:admin"
export const OAUTH_SCOPES = ["offline_access", ADMIN_SCOPE]

export function kaidoMcpUrls(): McpUrls {
  return mcpUrls({ siteUrl: env().KAIDO_URL })
}

/**
 * Better Auth for the admins: email and password, a sign-in link by email, and
 * the OAuth server for the MCP endpoint. Nobody signs themselves up: the first
 * account comes from /setup.
 */
export function createAuth(
  db: Db,
  { extraPlugins = [] }: { extraPlugins?: BetterAuthPlugin[] } = {},
) {
  const urls = kaidoMcpUrls()
  return betterAuth({
    ...mcpAuthPreset({
      urls,
      scopes: OAUTH_SCOPES,
      loginPage: paths.signIn(),
      consentPage: "/oauth/consent",
      // Kaido's own forms call these, with their limits: not open to others.
      disabledPaths: [
        "/sign-up/email",
        "/sign-in/email",
        "/sign-in/magic-link",
        "/change-password",
      ],
      extraPlugins: [
        magicLink({
          disableSignUp: true,
          sendMagicLink: async ({ email, url }) => {
            const user = await db.user.findUnique({ where: { email } })
            if (!user) return
            await sendMail(db, {
              to: email,
              subject: "Your sign-in link",
              heading: "Sign in",
              paragraphs: ["The link works once, for five minutes."],
              cta: { text: "Sign in", url },
              reason: "You asked for a sign-in link.",
            })
          },
        }),
        ...extraPlugins,
      ],
    }),
    appName: "Kaido",
    baseURL: urls.issuer,
    secret: env().KAIDO_AUTH_SECRET,
    // "mysql" only tells the adapter to keep lists as JSON text: Prisma reads a
    // NULL Postgres array as [], which the OAuth server takes as "none allowed".
    database: prismaAdapter(db, { provider: "mysql" }),
    emailAndPassword: { enabled: true, autoSignIn: true },
    databaseHooks: {
      user: {
        create: {
          // Whoever gets here holds the setup token or an invitation. Left
          // unverified, their first sign-in link would delete their password.
          before: async (user) => ({ data: { ...user, emailVerified: true } }),
        },
      },
    },
    telemetry: { enabled: false },
  })
}

export type Auth = ReturnType<typeof createAuth>

/**
 * Creates an admin. Call only after the setup token or an invitation was
 * checked.
 */
export async function createAdmin(
  auth: Auth,
  input: { name: string; email: string; password: string; verify: string },
  headers?: Headers,
): Promise<{ ok: true } | { ok: false; message: string; field: string }> {
  const { verify, ...body } = input
  const problem = validatePassword(body.password, verify)
  if (problem) return { ok: false, message: problem, field: "password" }
  await auth.api.signUpEmail({ body, headers })
  return { ok: true }
}

/** False for an admin who can only sign in with a link by email. */
export async function hasPassword(db: Db, userId: string): Promise<boolean> {
  const count = await db.account.count({
    where: { userId, providerId: "credential", password: { not: null } },
  })
  return count > 0
}

/**
 * Sets the password of the admin whose session is in `headers`, and ends their
 * other sessions. Who has a password must give it.
 */
export async function changePassword(
  db: Db,
  auth: Auth,
  input: {
    userId: string
    current: string
    password: string
    verify: string
    headers: Headers
  },
): Promise<Result> {
  const { current, password, headers } = input
  const problem = validatePassword(password, input.verify)
  if (problem) return fail("INVALID", problem, { field: "password" })
  if (await hasPassword(db, input.userId)) {
    try {
      await auth.api.changePassword({
        body: { currentPassword: current, newPassword: password },
        headers,
      })
    } catch (error) {
      const code = (error as { body?: { code?: string } }).body?.code
      if (code !== "INVALID_PASSWORD") throw error
      return fail("INVALID", "That is not your current password.", {
        field: "current",
      })
    }
  } else {
    await auth.api.setPassword({ body: { newPassword: password }, headers })
  }
  // Not `revokeOtherSessions` above: that replaces this session too, and the
  // page drawn with the answer would still ask for the old one.
  await auth.api.revokeOtherSessions({ headers })
  return ok()
}
