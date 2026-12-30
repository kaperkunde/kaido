import { createSign } from "node:crypto"

import { ok, type Result } from "@kaperkunde/next-kit"

import type { ForgeGrant } from "@/lib/core/contracts/forge"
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
  // Used for one thing only: see `workflowToken`.
  workflows: "write",
} as const

/** The App itself, not one of its installations, as GitHub has it now. */
export type AppSetup = {
  events: string[] | null
  permissions: Record<string, string> | null
  /** Where its owner sets both. The App's own page where GitHub does not say. */
  page: string
}

/** The last three need no permission that is not above. */
export const APP_EVENTS = [
  "issues",
  "issue_comment",
  "pull_request",
  "check_suite",
  "status",
  "push",
] as const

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

export type Installation = {
  id: string
  login: string
  /** The account is an organization's. Null: GitHub did not say. */
  organization: boolean | null
  /** What the account's owner has accepted. */
  permissions: Record<string, string>
}

type Account = { login?: string; type?: string } | null

type RawInstallation = {
  id: number
  account?: Account
  permissions?: Record<string, string>
}

const isOrganization = (account: Account | undefined) =>
  account?.type ? account.type === "Organization" : null

const toInstallation = (row: RawInstallation): Installation => ({
  id: String(row.id),
  login: row.account?.login ?? "unknown",
  organization: isOrganization(row.account),
  permissions: row.permissions ?? {},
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
  /** All that the installation has, also what the token was not given. */
  permissions: Record<string, string>
}

/** In memory only: installation tokens are never stored. */
const tokens = new Map<string, Token>()

export function forgetInstallationTokens(): void {
  tokens.clear()
}

const askToken = (app: GithubApp, installationId: string, body?: object) =>
  forgeRequest<{ token: string; expires_at: string }>(
    appClient(app),
    "POST",
    `/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
    body,
  )

/** For everything Kaido does by itself: never with `workflows`. */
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
  // One that is granted less than asked for is refused, so it asks first.
  const found = await getInstallation(app, installationId)
  if (!found.ok) return found
  const { permissions } = found.installation
  const others = Object.fromEntries(
    Object.entries(permissions).filter(([name]) => name !== "workflows"),
  )
  const response = await askToken(app, installationId, { permissions: others })
  if (!response.ok) return response
  const token = {
    token: response.data.token,
    expiresAt: Date.parse(response.data.expires_at),
    permissions,
  }
  tokens.set(key, token)
  return ok({ token })
}

/**
 * For the one merge or branch update of a workflow change that a person
 * pressed for, that is a routine one of the fixer, or that the target branch has
 * already: this repository only, and never kept. Null: the permission is
 * missing. It is asked anew, so one accepted a moment ago counts.
 */
export async function workflowToken(
  app: GithubApp,
  installationId: string,
  repository: string,
): Promise<Result<{ token: string | null }>> {
  const found = await getInstallation(app, installationId)
  if (!found.ok) return found
  if (found.installation.permissions.workflows !== "write") {
    return ok({ token: null })
  }
  const response = await askToken(app, installationId, {
    repositories: [repository],
    permissions: {
      contents: "write",
      pull_requests: "write",
      metadata: "read",
      workflows: "write",
    },
  })
  return response.ok ? ok({ token: response.data.token }) : response
}

/** Built from the App's own host, never from an address GitHub answers. */
const settingsOf = (app: GithubApp, owner: string, organization: boolean) => {
  const { web } = githubHost(app.htmlUrl)
  return organization
    ? `${web}/organizations/${encodeURIComponent(owner)}/settings`
    : `${web}/settings`
}

export async function readAppSetup(app: GithubApp): Promise<Result<AppSetup>> {
  const about = await forgeRequest<{
    slug?: string
    owner?: Account
    events?: string[]
    permissions?: Record<string, string>
  }>(appClient(app), "GET", "/app")
  if (!about.ok) return about
  const { slug, owner, events, permissions } = about.data ?? {}
  const owned = isOrganization(owner)
  return ok({
    events: events ?? null,
    permissions: permissions ?? null,
    page:
      owned === null
        ? app.htmlUrl
        : `${settingsOf(app, owner?.login ?? app.ownerLogin, owned)}/apps/${encodeURIComponent(slug || app.slug)}/permissions`,
  })
}

/**
 * Whether the installation has `workflows`, and the pages where a person sees
 * to it. Where GitHub does not say whose something is, a page that leads there
 * does.
 */
export async function readGithubGrant(
  app: GithubApp,
  installationId: string,
): Promise<Result<ForgeGrant>> {
  const found = await getInstallation(app, installationId)
  if (!found.ok) return found
  const { id, login, organization, permissions } = found.installation
  const setup = await readAppSetup(app)
  return ok({
    workflows: permissions.workflows === "write",
    appPage: setup.ok ? setup.page : app.htmlUrl,
    installationPage:
      organization === null
        ? `${app.htmlUrl}/installations/new`
        : `${settingsOf(app, login, organization)}/installations/${encodeURIComponent(id)}`,
  })
}

export function missingPermissions(
  granted: Record<string, string>,
): (keyof typeof APP_PERMISSIONS)[] {
  return (
    Object.entries(APP_PERMISSIONS) as [keyof typeof APP_PERMISSIONS, string][]
  )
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
