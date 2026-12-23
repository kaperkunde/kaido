import { createSign } from "node:crypto"

import { ok, type Result } from "@kaperkunde/next-kit"

import { secretBox } from "@/lib/core/security/secrets"
import type { GithubApp } from "@/lib/generated/prisma/client"

import { forgeRequest, type ForgeClient } from "../http"

/** Signing in as the install's GitHub App and as one of its installations. */

export const APP_PERMISSIONS = {
  issues: "write",
  pull_requests: "write",
  contents: "write",
  checks: "read",
  statuses: "read",
  metadata: "read",
} as const

/** The last two need no permission that is not above. */
export const APP_EVENTS = [
  "issues",
  "issue_comment",
  "pull_request",
  "check_suite",
  "status",
]

/** The web address of the GitHub the App lives on. */
export type GithubHost = { web: string; api: string; userGiven: boolean }

export function githubHost(web?: string | null): GithubHost {
  const origin = web ? new URL(web).origin : "https://github.com"
  return origin === "https://github.com"
    ? { web: origin, api: "https://api.github.com", userGiven: false }
    : { web: origin, api: `${origin}/api/v3`, userGiven: true }
}

const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url")

/** A ten minute RS256 token that says "I am the App". */
export function appJwt(
  appId: string,
  privateKey: string,
  now: Date = new Date(),
): string {
  const seconds = Math.floor(now.getTime() / 1000)
  const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
    iat: seconds - 60,
    exp: seconds + 540,
    iss: appId,
  })}`
  const signature = createSign("RSA-SHA256")
    .update(unsigned)
    .sign(privateKey, "base64url")
  return `${unsigned}.${signature}`
}

export function appClient(app: GithubApp): ForgeClient {
  const host = githubHost(app.htmlUrl)
  return {
    name: "GitHub",
    base: host.api,
    userGiven: host.userGiven,
    authorization: async () => {
      const key = secretBox("github-app:private-key").open(app.privateKeyBox)
      return ok({ value: `Bearer ${appJwt(app.appId, key)}` })
    },
  }
}

export type Installation = { id: string; login: string }

type RawInstallation = { id: number; account?: { login?: string } | null }

const toInstallation = (row: RawInstallation): Installation => ({
  id: String(row.id),
  login: row.account?.login ?? "unknown",
})

/** Asks GitHub: an id from a URL is not to be trusted. */
export async function getInstallation(
  app: GithubApp,
  id: string,
): Promise<Result<{ installation: Installation }>> {
  const response = await forgeRequest<RawInstallation>(
    appClient(app),
    "GET",
    `/app/installations/${encodeURIComponent(id)}`,
  )
  if (!response.ok) return response
  return ok({ installation: toInstallation(response.data) })
}

export async function listInstallations(
  app: GithubApp,
): Promise<Result<{ installations: Installation[] }>> {
  const response = await forgeRequest<RawInstallation[]>(
    appClient(app),
    "GET",
    "/app/installations?per_page=100",
  )
  if (!response.ok) return response
  return ok({ installations: response.data.map(toInstallation) })
}

type Token = {
  token: string
  expiresAt: number
  permissions: Record<string, string>
}

/** In memory only: installation tokens are never stored. */
const tokens = new Map<string, Token>()

export function forgetInstallationTokens(): void {
  tokens.clear()
}

export async function installationToken(
  app: GithubApp,
  installationId: string,
  { fresh = false }: { fresh?: boolean } = {},
): Promise<Result<{ token: Token }>> {
  const key = `${app.htmlUrl}|${app.appId}|${installationId}`
  const cached = tokens.get(key)
  if (!fresh && cached && cached.expiresAt - Date.now() > 5 * 60_000) {
    return ok({ token: cached })
  }
  const response = await forgeRequest<{
    token: string
    expires_at: string
    permissions?: Record<string, string>
  }>(
    appClient(app),
    "POST",
    `/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
  )
  if (!response.ok) return response
  const token = {
    token: response.data.token,
    expiresAt: Date.parse(response.data.expires_at),
    permissions: response.data.permissions ?? {},
  }
  tokens.set(key, token)
  return ok({ token })
}

export function missingPermissions(granted: Record<string, string>): string[] {
  return Object.entries(APP_PERMISSIONS)
    .filter(([name, level]) => {
      const has = granted[name]
      return !has || (level === "write" && has === "read")
    })
    .map(([name]) => name)
}

export type ManifestConversion = {
  id: number
  slug: string
  name: string
  html_url: string
  owner?: { login?: string } | null
  client_id: string
  client_secret: string
  webhook_secret: string
  pem: string
}

/** Trades the code of the manifest flow for the new App's credentials. */
export async function convertManifest(
  host: GithubHost,
  code: string,
): Promise<Result<{ app: ManifestConversion }>> {
  const response = await forgeRequest<ManifestConversion>(
    {
      name: "GitHub",
      base: host.api,
      userGiven: host.userGiven,
      // The code in the path is the only credential this call takes.
      authorization: async () => ok({ value: "" }),
    },
    "POST",
    `/app-manifests/${encodeURIComponent(code)}/conversions`,
  )
  if (!response.ok) return response
  return ok({ app: response.data })
}
