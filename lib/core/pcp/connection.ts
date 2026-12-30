import { randomBytes } from "node:crypto"

import { fail, ok, type Result } from "@kaperkunde/next-kit"
import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  OAuthError,
  refreshAuthorization,
  registerClient,
  startAuthorization,
  type AuthorizationServerMetadata,
} from "@modelcontextprotocol/client"
import { z } from "zod"

import { overrides } from "@/lib/core/overrides"
import { secretBox } from "@/lib/core/security/secrets"
import { hashToken } from "@/lib/core/security/tokens"
import { absolute, paths, siteUrl } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import { Prisma, type PcpConnection } from "@/lib/generated/prisma/client"
import { pcpErrors } from "@/lib/strings/pcp"

import { cancelCalls, dropToolAccess } from "./open"

/**
 * An organization's connection to a PCP. Kaido is an OAuth client of it, as
 * any app that uses `/mcp` is: an admin signs in there, says yes and picks what
 * Kaido's token reaches. The token stays here, sealed. No session gets it.
 */

const STATE_MS = 30 * 60_000
const REQUEST_MS = 15_000
/** A token that ends sooner than this is renewed first. */
const RENEW_MS = 60_000
/** For a renewal, which holds the row. */
export const LOCK = { timeout: 45_000, maxWait: 45_000 }

const tokensSchema = z.object({ access: z.string(), refresh: z.string() })
type Tokens = z.infer<typeof tokensSchema>

const box = (id: string) => secretBox(`pcp:${id}`)

/**
 * A fetch that reaches the PCP's own address and nothing else, wherever its
 * answers point. An admin gave that address, and it may be on their network.
 */
export function pcpFetch(address: string, timeoutMs = REQUEST_MS) {
  const { origin } = new URL(address)
  return async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (url.origin !== origin) throw new TypeError("Not the PCP's address")
    return (overrides.pcp ?? fetch)(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.any([
        AbortSignal.timeout(timeoutMs),
        ...(init?.signal ? [init.signal] : []),
      ]),
    })
  }
}

export const mcpUrl = (address: string) => `${address}/mcp`

/** Its address from what a person typed, or null. */
export function readAddress(typed: string): string | null {
  const text = typed.trim()
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`)
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    // The token travels there: only encrypted, or on this machine.
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
      return null
    }
    if (url.username || url.password) return null
    const path = url.pathname.replace(/\/+$/, "").replace(/\/mcp$/, "")
    return `${url.origin}${path}`
  } catch {
    return null
  }
}

/** What PCP says of its sign-in, if all of it is on its own address. */
async function discover(
  address: string,
): Promise<Result<{ metadata: AuthorizationServerMetadata }>> {
  const { origin } = new URL(address)
  let found
  try {
    found = await discoverOAuthServerInfo(mcpUrl(address), {
      fetchFn: pcpFetch(address),
    })
  } catch {
    return fail("UNAVAILABLE", pcpErrors.notPcp, { field: "address" })
  }
  const { resourceMetadata, authorizationServerMetadata: metadata } = found
  if (!resourceMetadata || !metadata?.registration_endpoint) {
    return fail("INVALID", pcpErrors.notPcp, { field: "address" })
  }
  const all = [
    resourceMetadata.resource,
    metadata.issuer,
    metadata.authorization_endpoint,
    metadata.token_endpoint,
    metadata.registration_endpoint,
  ]
  const here = all.every(
    (url) => URL.canParse(url) && new URL(url).origin === origin,
  )
  return here && resourceMetadata.resource === mcpUrl(address)
    ? ok({ metadata })
    : fail("INVALID", pcpErrors.elsewhere, { field: "address" })
}

const metadataOf = (row: Pick<PcpConnection, "metadata">) =>
  row.metadata as unknown as AuthorizationServerMetadata

const redirectUrl = () => absolute(paths.pcpConnected())

/**
 * Makes a client in that PCP and says where the admin signs in. Nothing is
 * connected before they come back.
 */
export async function startPcp(
  db: Db,
  {
    orgId,
    address: typed,
    userId,
  }: { orgId: string; address: string; userId: string },
  now: Date,
): Promise<Result<{ url: string }>> {
  const address = readAddress(typed)
  if (!address) return fail("INVALID", pcpErrors.address, { field: "address" })
  if (!readAddress(siteUrl())) return fail("INVALID", pcpErrors.kaidoAddress)
  const before = await db.pcpConnection.findUnique({ where: { orgId } })
  if (before && opened(before)) return fail("CONFLICT", pcpErrors.connected)
  const found = await discover(address)
  if (!found.ok) return found
  const { metadata } = found
  let clientId: string
  let asked: { authorizationUrl: URL; codeVerifier: string }
  const state = randomBytes(24).toString("base64url")
  try {
    const client = await registerClient(address, {
      metadata,
      clientMetadata: {
        client_name: `Kaido (${new URL(siteUrl()).host})`,
        client_uri: siteUrl(),
        redirect_uris: [redirectUrl()],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
      fetchFn: pcpFetch(address),
    })
    clientId = client.client_id
    asked = await startAuthorization(address, {
      metadata,
      clientInformation: { client_id: clientId },
      redirectUrl: redirectUrl(),
      state,
      resource: mcpUrl(address),
    })
  } catch {
    return fail("UNAVAILABLE", pcpErrors.silent)
  }
  const fresh = {
    address,
    metadata: metadata as unknown as Prisma.InputJsonObject,
    clientId,
    stateHash: hashToken(state),
    startedById: userId,
    stateExpiresAt: new Date(+now + STATE_MS),
  }
  const begun = await db.$transaction(async (tx) => {
    // Again: another sign-in may have ended meanwhile.
    const row = await held(tx, orgId)
    if (row && opened(row)) return false
    if (row?.tokensBox) await lose(tx, row, now)
    const { id } = await tx.pcpConnection.upsert({
      where: { orgId },
      create: { orgId, ...fresh },
      update: fresh,
    })
    await tx.pcpConnection.update({
      where: { id },
      data: { verifierBox: box(id).seal(asked.codeVerifier) },
    })
    return true
  }, LOCK)
  return begun
    ? ok({ url: asked.authorizationUrl.toString() })
    : fail("CONFLICT", pcpErrors.connected)
}

const NO_SIGN_IN = {
  stateHash: null,
  verifierBox: null,
  startedById: null,
  stateExpiresAt: null,
}

/** PCP sent the admin back. `declined`: they said no there. */
export async function finishPcp(
  db: Db,
  input: {
    state: string
    code: string | null
    iss: string | null
    admin: { id: string; name: string }
  },
  now: Date,
): Promise<Result<{ declined: boolean }>> {
  const stateHash = hashToken(input.state)
  const row = await db.pcpConnection.findUnique({ where: { stateHash } })
  if (!row || row.startedById !== input.admin.id) {
    return fail("INVALID", pcpErrors.signIn)
  }
  const { count } = await db.pcpConnection.updateMany({
    where: { id: row.id, stateHash },
    data: NO_SIGN_IN,
  })
  if (count === 0 || !row.verifierBox || !(row.stateExpiresAt! > now)) {
    return fail("INVALID", pcpErrors.signIn)
  }
  if (!input.code) {
    // Their no answers the request that led there too.
    await db.pcpProposal.deleteMany({
      where: { orgId: row.orgId, address: row.address },
    })
    return ok({ declined: true })
  }
  let given
  try {
    given = await exchangeAuthorization(row.address, {
      metadata: metadataOf(row),
      clientInformation: { client_id: row.clientId },
      authorizationCode: input.code,
      ...(input.iss ? { iss: input.iss } : {}),
      codeVerifier: box(row.id).open(row.verifierBox),
      redirectUri: redirectUrl(),
      resource: mcpUrl(row.address),
      fetchFn: pcpFetch(row.address),
    })
  } catch {
    return fail("INVALID", pcpErrors.signIn)
  }
  const { access_token: access, refresh_token: refresh } = given
  if (!refresh) return fail("INVALID", pcpErrors.unreadable)
  const kept = await db.$transaction(async (tx) => {
    // Only where nobody began anew meanwhile, perhaps with another address.
    const { count } = await tx.pcpConnection.updateMany({
      where: {
        id: row.id,
        address: row.address,
        clientId: row.clientId,
        stateHash: null,
      },
      data: {
        ...sealed(row.id, access, refresh, given.expires_in, now),
        connectedBy: input.admin.name,
        connectedAt: now,
        lostAt: null,
      },
    })
    if (count === 0) return false
    // What was allowed was allowed for the connection before.
    await tx.allowedTool.deleteMany({ where: { app: { orgId: row.orgId } } })
    await tx.toolProposal.deleteMany({ where: { orgId: row.orgId } })
    await tx.pcpProposal.deleteMany({ where: { orgId: row.orgId } })
    await dropToolAccess(tx, { orgId: row.orgId }, now)
    return true
  }, LOCK)
  if (!kept) {
    await revoke(row, refresh)
    return fail("INVALID", pcpErrors.signIn)
  }
  return ok({ declined: false })
}

function sealed(
  id: string,
  access: string,
  refresh: string,
  seconds: number | undefined,
  now: Date,
) {
  const tokens: Tokens = { access, refresh }
  return {
    tokensBox: box(id).seal(JSON.stringify(tokens)),
    expiresAt: new Date(+now + (seconds ?? 3600) * 1000),
  }
}

/** Null also where they cannot be read, as after a change of the secret key. */
export function opened(row: PcpConnection): Tokens | null {
  if (!row.tokensBox) return null
  try {
    return tokensSchema.parse(JSON.parse(box(row.id).open(row.tokensBox)))
  } catch {
    return null
  }
}

type Tx = Prisma.TransactionClient

/** The organization's row, held until the transaction ends. */
export async function held(
  tx: Tx,
  orgId: string,
): Promise<PcpConnection | null> {
  await tx.$queryRaw`SELECT "id" FROM "PcpConnection" WHERE "orgId" = ${orgId} FOR UPDATE`
  return tx.pcpConnection.findUnique({ where: { orgId } })
}

/**
 * The token for a call, renewed first where it has to be. `refused` is one PCP
 * did not take. A refresh token works once, so one at a time does this.
 */
export async function pcpToken(
  db: Db,
  orgId: string,
  now: Date,
  refused?: string,
): Promise<Result<{ address: string; token: string }>> {
  return db.$transaction(async (tx) => {
    const row = await held(tx, orgId)
    const tokens = row && opened(row)
    if (!row || !tokens) {
      if (row?.tokensBox) await lose(tx, row, now)
      return fail("CONFLICT", pcpErrors.notConnected)
    }
    const { address } = row
    const good = +row.expiresAt! - +now > RENEW_MS && tokens.access !== refused
    if (good) return ok({ address, token: tokens.access })
    let given
    try {
      given = await refreshAuthorization(address, {
        metadata: metadataOf(row),
        clientInformation: { client_id: row.clientId },
        refreshToken: tokens.refresh,
        resource: mcpUrl(address),
        fetchFn: pcpFetch(address),
      })
    } catch (error) {
      // Only its own no counts. Any other trouble passes.
      const no =
        OAuthError.isInstance(error) &&
        ["invalid_grant", "invalid_client", "unauthorized_client"].includes(
          error.code,
        )
      if (!no) return fail("UNAVAILABLE", pcpErrors.silent)
      await lose(tx, row, now)
      return fail("CONFLICT", pcpErrors.notConnected)
    }
    await tx.pcpConnection.update({
      where: { id: row.id },
      data: sealed(
        row.id,
        given.access_token,
        given.refresh_token ?? tokens.refresh,
        given.expires_in,
        now,
      ),
    })
    return ok({ address, token: given.access_token })
  }, LOCK)
}

async function lose(tx: Tx, row: PcpConnection, now: Date) {
  await tx.pcpConnection.update({
    where: { id: row.id },
    data: { tokensBox: null, expiresAt: null, lostAt: now },
  })
  await cancelCalls(tx, { orgId: row.orgId }, now)
  await dropToolAccess(tx, { orgId: row.orgId }, now)
}

/** PCP refused a token that was just renewed. */
export async function pcpLost(db: Db, orgId: string, token: string, now: Date) {
  await db.$transaction(async (tx) => {
    const row = await held(tx, orgId)
    if (row && opened(row)?.access === token) await lose(tx, row, now)
  }, LOCK)
}

/**
 * Forgets the tokens at once, whether or not PCP answers, and ends them there.
 * `ended`: PCP said that it did.
 */
export async function disconnectPcp(
  db: Db,
  orgId: string,
  now: Date,
): Promise<Result<{ ended: boolean }>> {
  const had = await db.$transaction(async (tx) => {
    const row = await held(tx, orgId)
    if (!row) return null
    const tokens = opened(row)
    await tx.pcpConnection.update({
      where: { id: row.id },
      data: {
        ...NO_SIGN_IN,
        tokensBox: null,
        expiresAt: null,
        connectedAt: null,
        connectedBy: null,
        lostAt: null,
      },
    })
    await cancelCalls(tx, { orgId }, now)
    await dropToolAccess(tx, { orgId }, now)
    await tx.toolProposal.deleteMany({ where: { orgId } })
    return { row, tokens }
  }, LOCK)
  if (!had) return fail("NOT_FOUND", pcpErrors.notConnected)
  const { row, tokens } = had
  if (!tokens) return ok({ ended: !row.tokensBox })
  return ok({ ended: await revoke(row, tokens.refresh) })
}

/** Ends a token in PCP. Whether it said that it did. */
async function revoke(row: PcpConnection, refresh: string): Promise<boolean> {
  const { revocation_endpoint: endpoint } = row.metadata as Prisma.JsonObject
  if (typeof endpoint !== "string") return false
  try {
    const answer = await pcpFetch(row.address)(endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      // Ends the whole token there, with its sign-ins.
      body: new URLSearchParams({
        token: refresh,
        token_type_hint: "refresh_token",
        client_id: row.clientId,
      }).toString(),
    })
    return answer.ok
  } catch {
    return false
  }
}

export type PcpView = {
  state: "none" | "connected" | "lost"
  /** Also of one that was disconnected, to connect it again. */
  address: string | null
  connectedBy: string | null
  connectedAt: Date | null
}

export async function pcpView(db: Db, orgId: string): Promise<PcpView> {
  const row = await db.pcpConnection.findUnique({ where: { orgId } })
  return {
    state: row?.tokensBox ? "connected" : row?.lostAt ? "lost" : "none",
    address: row?.address ?? null,
    connectedBy: row?.tokensBox ? row.connectedBy : null,
    connectedAt: row?.tokensBox ? row.connectedAt : null,
  }
}

export const isConnected = async (db: Db, orgId: string) =>
  (await db.pcpConnection.count({
    where: { orgId, tokensBox: { not: null } },
  })) > 0

/** Whether any organization has one, also one whose connection was lost. */
export const usesPcp = async (db: Db) =>
  (await db.pcpConnection.count({
    where: { OR: [{ tokensBox: { not: null } }, { lostAt: { not: null } }] },
  })) > 0
