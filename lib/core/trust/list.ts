import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { ForgeAccount } from "@/lib/core/contracts/forge"
import { adapterFor } from "@/lib/core/forge/adapters"
import { cleanEmail } from "@/lib/core/portal/shared"
import type { Db } from "@/lib/db"
import type { TrustedRequester } from "@/lib/generated/prisma/client"
import { trustErrors } from "@/lib/strings/trust"

import { cleanLabel } from "./describe"

/**
 * The list of trusted GitHub accounts and email addresses. An entry does
 * nothing until an admin confirms it in the browser, and is never deleted:
 * removing one marks it.
 */

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const SEEN_MAX = 10

type By = { userId: string; name: string }

type Forge = Extract<
  Awaited<ReturnType<typeof adapterFor>>,
  { ok: true }
>["forge"]

/** Asks GitHub through the organization's connections, until one answers. */
async function lookUp(
  db: Db,
  orgId: string,
  ask: (forge: Forge) => ReturnType<Forge["findUser"]>,
  missing: string,
): Promise<Result<{ account: ForgeAccount }>> {
  const connections = await db.forgeConnection.findMany({
    where: { orgId, provider: "github" },
    orderBy: { createdAt: "asc" },
  })
  let failed: Result<{ account: ForgeAccount }> = fail(
    "INVALID",
    trustErrors.noGithub,
  )
  for (const connection of connections) {
    const adapter = await adapterFor(db, connection)
    if (!adapter.ok) {
      failed = adapter
      continue
    }
    const found = await ask(adapter.forge)
    if (!found.ok) {
      failed = found
      continue
    }
    return found.account
      ? ok({ account: found.account })
      : fail("NOT_FOUND", missing, { field: "login" })
  }
  return failed
}

const picture = (account: ForgeAccount) =>
  account.avatarUrl?.startsWith("https://") ? account.avatarUrl : null

type Proposal = {
  orgId: string
  /** One of the two. */
  login?: string
  email?: string
  label?: string
  appId?: string | null
  /** The account the admin was shown, where they picked one already seen. */
  githubId?: string | null
  by: By
  throughMcp: boolean
  now: Date
}

export async function proposeTrusted(
  db: Db,
  input: Proposal,
): Promise<Result<{ entry: TrustedRequester }>> {
  if (Boolean(input.login) === Boolean(input.email)) {
    return fail("INVALID", trustErrors.oneOf, { field: "login" })
  }
  if (input.email) {
    const email = cleanEmail(input.email)
    return email
      ? store(db, input, { email })
      : fail("INVALID", trustErrors.badEmail, { field: "email" })
  }
  const login = input.login!.trim().replace(/^@/, "")
  if (!LOGIN.test(login)) {
    return fail("INVALID", trustErrors.badLogin, { field: "login" })
  }
  const found = await lookUp(
    db,
    input.orgId,
    (forge) => forge.findUser(login),
    trustErrors.noAccount,
  )
  if (!found.ok) return found
  const { account } = found
  if (account.type !== "User") {
    return fail("INVALID", trustErrors.notAPerson, { field: "login" })
  }
  if (input.githubId && input.githubId !== account.id) {
    return fail("CONFLICT", trustErrors.changed, { field: "login" })
  }
  return store(db, input, {
    githubId: account.id,
    login: account.login,
    avatarUrl: picture(account),
    accountCreatedAt: account.createdAt,
  })
}

type Who =
  | { email: string }
  | {
      githubId: string
      login: string
      avatarUrl: string | null
      accountCreatedAt: Date | null
    }

/** Proposes them, unless they are listed or proposed already. */
async function store(
  db: Db,
  input: Omit<Proposal, "login" | "email" | "githubId">,
  who: Who,
): Promise<Result<{ entry: TrustedRequester }>> {
  const appId = input.appId ?? null
  const existing = await db.trustedRequester.findFirst({
    where: {
      orgId: input.orgId,
      ...("email" in who ? { email: who.email } : { githubId: who.githubId }),
      appId,
      removedAt: null,
    },
  })
  if (existing) {
    return existing.confirmedAt
      ? fail("CONFLICT", trustErrors.listed, { field: "login" })
      : ok({ entry: existing })
  }
  const entry = await db.trustedRequester.create({
    data: {
      orgId: input.orgId,
      appId,
      ...who,
      label: cleanLabel(input.label ?? ""),
      proposedById: input.by.userId,
      proposedByName: input.by.name,
      proposedViaMcp: input.throughMcp,
      proposedAt: input.now,
    },
  })
  return ok({ entry })
}

/**
 * Only a signed-in admin's browser gets here (lib/actions/trust). It is not an
 * action in the registry, so no MCP client can call it.
 */
export async function confirmTrusted(
  db: Db,
  input: { orgId: string; id: string; by: By; now: Date },
): Promise<Result> {
  // The login may be old by now: show the current one before adding anybody.
  const proposal = await db.trustedRequester.findFirst({
    where: { id: input.id, orgId: input.orgId },
  })
  const githubId = proposal?.githubId
  if (githubId && !proposal.removedAt && !proposal.confirmedAt) {
    const found = await lookUp(
      db,
      input.orgId,
      (forge) => forge.findUserById(githubId),
      trustErrors.accountGone,
    )
    if (!found.ok) return found
    const { account } = found
    if (account.login !== proposal.login) {
      await db.trustedRequester.update({
        where: { id: proposal.id },
        data: { login: account.login, avatarUrl: picture(account) },
      })
      return fail("CONFLICT", trustErrors.renamed(account.login))
    }
  }
  return db.$transaction(async (tx) => {
    // Holds the organization's row, so two clicks cannot add one twice.
    await tx.organization.update({
      where: { id: input.orgId },
      data: { updatedAt: input.now },
    })
    const entry = await tx.trustedRequester.findFirst({
      where: { id: input.id, orgId: input.orgId },
    })
    if (!entry) return fail("NOT_FOUND", trustErrors.noEntry)
    if (entry.removedAt) return fail("CONFLICT", trustErrors.removed)
    if (entry.confirmedAt) return ok()
    const listed = await tx.trustedRequester.count({
      where: {
        orgId: input.orgId,
        githubId: entry.githubId,
        email: entry.email,
        appId: entry.appId,
        removedAt: null,
        confirmedAt: { not: null },
      },
    })
    if (listed > 0) return fail("CONFLICT", trustErrors.listed)
    await tx.trustedRequester.update({
      where: { id: entry.id },
      data: {
        confirmedById: input.by.userId,
        confirmedByName: input.by.name,
        confirmedAt: input.now,
      },
    })
    return ok()
  })
}

/** Takes effect at once. Removing twice changes nothing. */
export async function removeTrusted(
  db: Db,
  input: { orgId: string; id: string; by: By; now: Date },
): Promise<Result> {
  const where = { id: input.id, orgId: input.orgId }
  if (!(await db.trustedRequester.findFirst({ where }))) {
    return fail("NOT_FOUND", trustErrors.noEntry)
  }
  await db.trustedRequester.updateMany({
    where: { ...where, removedAt: null },
    data: {
      removedById: input.by.userId,
      removedByName: input.by.name,
      removedAt: input.now,
    },
  })
  return ok()
}

/** Accounts that reported something here and have no entry. */
async function seen(db: Db, orgId: string, listed: string[]) {
  const reports = await db.report.findMany({
    where: {
      app: { orgId },
      channel: "forge",
      authorId: { not: null, notIn: listed },
      authorLogin: { not: null },
    },
    orderBy: { createdAt: "desc" },
    distinct: ["authorId"],
    take: SEEN_MAX * 2,
    select: { authorId: true, authorLogin: true },
  })
  return reports
    .filter((row) => !row.authorLogin!.endsWith("[bot]"))
    .slice(0, SEEN_MAX)
    .map((row) => ({ githubId: row.authorId!, login: row.authorLogin! }))
}

export async function listTrusted(db: Db, orgId: string) {
  const [rows, apps] = await Promise.all([
    db.trustedRequester.findMany({
      where: { orgId },
      orderBy: [{ proposedAt: "desc" }, { id: "desc" }],
    }),
    db.app.findMany({
      where: { orgId },
      select: { id: true, slug: true, name: true },
    }),
  ])
  const app = new Map(apps.map((row) => [row.id, row]))
  const view = (row: TrustedRequester) => ({
    id: row.id,
    githubId: row.githubId,
    login: row.login,
    email: row.email,
    label: row.label,
    avatarUrl: row.avatarUrl,
    accountCreatedAt: row.accountCreatedAt?.toISOString() ?? null,
    app: row.appId ? (app.get(row.appId)?.slug ?? null) : null,
    appName: row.appId ? (app.get(row.appId)?.name ?? null) : null,
    allApps: !row.appId,
    status: row.removedAt
      ? ("removed" as const)
      : row.confirmedAt
        ? ("trusted" as const)
        : ("proposed" as const),
    proposedBy: row.proposedByName,
    proposedThroughAgent: row.proposedViaMcp,
    proposedAt: row.proposedAt.toISOString(),
    confirmedBy: row.confirmedByName,
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    removedBy: row.removedByName,
    removedAt: row.removedAt?.toISOString() ?? null,
  })
  return {
    entries: rows.map(view),
    seen: await seen(
      db,
      orgId,
      rows.flatMap((row) =>
        row.githubId && !row.removedAt ? [row.githubId] : [],
      ),
    ),
  }
}
