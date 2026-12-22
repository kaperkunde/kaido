import { randomBytes } from "node:crypto"

import { fail, ok, type Result } from "@kaperkunde/next-kit"
import { isPublicAddress } from "@kaperkunde/security/net"

import { newSigningSecret } from "@/lib/core/security/hmac"
import { secretBox } from "@/lib/core/security/secrets"
import { hashToken } from "@/lib/core/security/tokens"
import { absolute, paths, siteUrl } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import { forgeErrors } from "@/lib/strings/forge"

import {
  APP_EVENTS,
  APP_PERMISSIONS,
  convertManifest,
  getInstallation,
  githubHost,
} from "./github/app"

/** Making the install's GitHub App and installing it, through the browser. */

const STATE_MS = 30 * 60_000

/** Why a forge on the internet cannot reach this install, or null. */
export function publicUrlProblem(): string | null {
  const url = new URL(siteUrl())
  const host = url.hostname.replace(/^\[|\]$/g, "")
  const local =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    (/^[\d.]+$|:/.test(host) && !isPublicAddress(host))
  return url.protocol !== "https:" || local ? forgeErrors.notPublic : null
}

/** A path on this install, or nothing. */
export function safeReturnTo(value: string | null | undefined): string | null {
  return value && /^\/(?![/\\])[^\\\s]*$/.test(value) ? value : null
}

/** An https origin, or null. */
export function originOf(value: string): string | null {
  try {
    const url = new URL(value.trim())
    return url.protocol === "https:" && !url.username && !url.password
      ? url.origin
      : null
  } catch {
    return null
  }
}

type Who = { userId: string; orgId: string; returnTo?: string | null }

/**
 * A single-use state. It carries the GitHub it belongs to, which the hash
 * covers, so the callback cannot be pointed elsewhere.
 */
async function newState(db: Db, who: Who, web: string): Promise<string> {
  const state = `${randomBytes(24).toString("base64url")}.${Buffer.from(
    web,
  ).toString("base64url")}`
  await db.forgeSetupState.create({
    data: {
      stateHash: hashToken(state),
      userId: who.userId,
      orgId: who.orgId,
      returnTo: safeReturnTo(who.returnTo),
      expiresAt: new Date(Date.now() + STATE_MS),
    },
  })
  return state
}

/** The state's row, once, for the admin who started it. */
export async function takeState(db: Db, state: string, userId: string) {
  const stateHash = hashToken(state)
  const row = await db.forgeSetupState.findUnique({ where: { stateHash } })
  if (!row || row.userId !== userId) return null
  const { count } = await db.forgeSetupState.deleteMany({
    where: { stateHash },
  })
  if (count === 0 || row.expiresAt < new Date()) return null
  const web = Buffer.from(state.split(".")[1] ?? "", "base64url").toString()
  return { ...row, web }
}

/** What the browser posts to GitHub to create the App. */
export async function startManifest(
  db: Db,
  who: Who,
  {
    enterpriseUrl,
    owner,
  }: { enterpriseUrl?: string | null; owner?: string | null } = {},
): Promise<Result<{ url: string; manifest: string }>> {
  const problem = publicUrlProblem()
  if (problem) return fail("INVALID", problem)
  if (await db.githubApp.findUnique({ where: { id: "install" } })) {
    return fail("CONFLICT", forgeErrors.appExists)
  }
  const web = enterpriseUrl ? originOf(enterpriseUrl) : githubHost().web
  if (!web) {
    return fail("INVALID", forgeErrors.baseUrl, { field: "baseUrl" })
  }
  if (owner && !/^[A-Za-z0-9-]{1,39}$/.test(owner)) {
    return fail("INVALID", "That is not an organization name.", {
      field: "owner",
    })
  }
  const state = await newState(db, who, web)
  const manifest = {
    // Unique on GitHub, at most 34 characters; editable there.
    name: `Kaido ${new URL(siteUrl()).hostname}`.slice(0, 34),
    url: siteUrl(),
    hook_attributes: {
      url: absolute(paths.forgeWebhook("github")),
      active: true,
    },
    redirect_url: absolute(paths.githubAppCreated()),
    setup_url: absolute(paths.githubAppInstalled()),
    // Public, so it can be installed on more accounts than its owner's.
    public: true,
    default_permissions: APP_PERMISSIONS,
    default_events: APP_EVENTS,
  }
  const at = owner ? `/organizations/${owner}` : ""
  return ok({
    url: `${web}${at}/settings/apps/new?state=${encodeURIComponent(state)}`,
    manifest: JSON.stringify(manifest),
  })
}

/** Where to install the App on an account. */
export async function installUrl(
  db: Db,
  who: Who,
): Promise<Result<{ url: string }>> {
  const app = await db.githubApp.findUnique({ where: { id: "install" } })
  if (!app) return fail("NOT_FOUND", forgeErrors.noApp)
  const state = await newState(db, who, new URL(app.htmlUrl).origin)
  return ok({
    url: `${app.htmlUrl}/installations/new?state=${encodeURIComponent(state)}`,
  })
}

/** GitHub sent the admin back with the code of their new App. */
export async function finishManifest(
  db: Db,
  input: { code: string; state: string; userId: string },
): Promise<Result<{ url: string }>> {
  const row = await takeState(db, input.state, input.userId)
  if (!row) return fail("INVALID", forgeErrors.setup)
  if (await db.githubApp.findUnique({ where: { id: "install" } })) {
    return fail("CONFLICT", forgeErrors.appExists)
  }
  const host = githubHost(row.web)
  const converted = await convertManifest(host, input.code)
  if (!converted.ok) return converted
  const { app } = converted
  // The App must live where the admin was sent.
  if (new URL(app.html_url).origin !== host.web) {
    return fail("INVALID", forgeErrors.setup)
  }
  await db.githubApp.create({
    data: {
      id: "install",
      appId: String(app.id),
      slug: app.slug,
      name: app.name,
      htmlUrl: app.html_url,
      ownerLogin: app.owner?.login ?? "",
      clientId: app.client_id,
      clientSecretBox: secretBox("github-app:client-secret").seal(
        app.client_secret,
      ),
      privateKeyBox: secretBox("github-app:private-key").seal(app.pem),
      // GitHub makes one; a hook without would be unsigned.
      webhookSecretBox: secretBox("github-app:webhook-secret").seal(
        app.webhook_secret || newSigningSecret(),
      ),
    },
  })
  return installUrl(db, row)
}

/** Links an installation to an organization, after asking GitHub about it. */
export async function connectInstallation(
  db: Db,
  orgId: string,
  installationId: string,
): Promise<Result<{ connectionId: string }>> {
  const app = await db.githubApp.findUnique({ where: { id: "install" } })
  if (!app) return fail("NOT_FOUND", forgeErrors.noApp)
  if (!/^\d{1,20}$/.test(installationId)) {
    return fail("INVALID", forgeErrors.noConnection)
  }
  const found = await getInstallation(app, installationId)
  if (!found.ok) return found
  const { id, login } = found.installation
  const connection = await db.forgeConnection.upsert({
    where: { orgId_installationId: { orgId, installationId: id } },
    create: {
      orgId,
      provider: "github",
      installationId: id,
      accountLogin: login,
      label: login,
    },
    update: { accountLogin: login, label: login },
  })
  return ok({ connectionId: connection.id })
}
