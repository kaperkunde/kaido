import { fail, ok, type Result } from "@kaperkunde/next-kit"
import { z } from "zod"

import { LIVE } from "@/lib/core/apps/live"
import { allPrivate } from "@/lib/core/repos/links"
import { siteUrl } from "@/lib/core/urls"
import type { Db, DbTx } from "@/lib/db"
import { pcpErrors } from "@/lib/strings/pcp"

import { allow, allowable, unchanged } from "./calls"
import { held, isConnected, LOCK, opened, readAddress } from "./connection"

/**
 * What somebody, mostly an agent, asks an admin to allow: to connect a PCP, or
 * to give apps' fixers its tools. A proposal gives nothing. An admin says yes
 * in the browser (`lib/actions/pcp.ts`), to exactly what the row holds: none is
 * ever changed.
 */

/** Requests for tools that wait at once, in an organization. */
const WAITING_MAX = 10
export const APPS_MAX = 20
/** Different ones in one request: PCP is asked about each. */
export const TOOLS_MAX = 20

type By = { by: string; throughMcp: boolean; now: Date }

const proposedBy = ({ by, throughMcp, now }: By) => ({
  proposedByName: by,
  proposedViaMcp: throughMcp,
  proposedAt: now,
})

const said = (row: {
  id: string
  proposedByName: string
  proposedViaMcp: boolean
  proposedAt: Date
}) => ({
  proposal: row.id,
  proposedBy: row.proposedByName,
  throughAgent: row.proposedViaMcp,
  proposedAt: row.proposedAt.toISOString(),
})

/**
 * Asks to connect a PCP. Kaido sends nothing to the address: an agent must not
 * make it look around its network. `proposal` null: that one is connected.
 */
export async function proposePcp(
  db: Db,
  { orgId, address: typed, ...by }: { orgId: string; address: string } & By,
): Promise<Result<{ address: string; proposal: string | null }>> {
  const address = readAddress(typed)
  if (!address) return fail("INVALID", pcpErrors.address, { field: "address" })
  if (!readAddress(siteUrl())) return fail("INVALID", pcpErrors.kaidoAddress)
  const row = await db.pcpConnection.findUnique({ where: { orgId } })
  if (row && opened(row)) {
    return row.address === address
      ? ok({ address, proposal: null })
      : fail("CONFLICT", pcpErrors.connected)
  }
  // Another address gets another id, so an open page never stands for it.
  await db.pcpProposal.deleteMany({
    where: { orgId, address: { not: address } },
  })
  const { id } = await db.pcpProposal.upsert({
    where: { orgId },
    create: { orgId, address, ...proposedBy(by) },
    update: {},
  })
  return ok({ address, proposal: id })
}

/** The one that waits, or null. */
export async function pcpProposal(db: Db, orgId: string) {
  const row = await db.pcpProposal.findUnique({ where: { orgId } })
  return row && { ...said(row), address: row.address }
}

/** The same for its page, which knows only the link. */
export async function pcpProposalById(db: Db, id: string) {
  const row = await db.pcpProposal.findUnique({
    where: { id },
    include: { org: { select: { id: true, slug: true, name: true } } },
  })
  return row && { ...said(row), address: row.address, org: row.org }
}

/** What a request holds: each tool as it was when it was asked for. */
const wantedSchema = z.array(
  z.object({
    appId: z.string(),
    tools: z.array(
      z.object({ tool: z.string(), tier: z.string(), inputSchema: z.string() }),
    ),
  }),
)
type Wanted = z.infer<typeof wantedSchema>

/** Whether two ask for the same. Both are in order. */
const sameWish = (one: Wanted, other: Wanted) =>
  one.length === other.length &&
  one.every(({ appId, tools }, i) => {
    const { appId: otherId, tools: others } = other[i]!
    return (
      appId === otherId &&
      tools.length === others.length &&
      tools.every(
        (tool, j) =>
          tool.tool === others[j]!.tool && unchanged(tool, others[j]!),
      )
    )
  })

/**
 * Whether all of these apps are in use, which stays so until the transaction
 * ends. Before any request is touched: removing an app takes them in that order.
 */
async function heldLive(tx: DbTx, orgId: string, ids: string[]) {
  const live = await tx.$queryRaw<unknown[]>`
    SELECT "id" FROM "App"
    WHERE "orgId" = ${orgId} AND "id" = ANY(${ids}) AND "archivedAt" IS NULL
    ORDER BY "id" FOR UPDATE`
  return live.length === ids.length
}

/**
 * Asks to let apps' fixers ask for tools, and to allow some for good. `proposal`
 * null: the apps have all of it.
 */
export async function proposeTools(
  db: Db,
  {
    orgId,
    apps: asked,
    ...by
  }: { orgId: string; apps: { app: string; tools: string[] }[] } & By,
): Promise<Result<{ proposal: string | null }>> {
  if (!(await isConnected(db, orgId))) {
    return fail("CONFLICT", pcpErrors.notConnected)
  }
  const bySlug = new Map<string, Set<string>>()
  for (const { app, tools } of asked) {
    const all = bySlug.get(app) ?? new Set()
    for (const tool of tools) all.add(tool.trim())
    bySlug.set(app, all)
  }
  const apps = await db.app.findMany({
    where: { orgId, slug: { in: [...bySlug.keys()] }, ...LIVE },
    include: { allowedTools: true },
    orderBy: { id: "asc" },
  })
  const unknown = [...bySlug.keys()].find(
    (slug) => !apps.some((app) => app.slug === slug),
  )
  if (unknown !== undefined) {
    return fail("NOT_FOUND", `${unknown}: ${pcpErrors.noApp}`)
  }
  const names = [...new Set([...bySlug.values()].flatMap((all) => [...all]))]
  if (names.length > TOOLS_MAX) {
    return fail("INVALID", pcpErrors.manyTools(TOOLS_MAX))
  }
  const known = new Map<string, { tier: string; inputSchema: string }>()
  for (const tool of names) {
    const found = await allowable(db, orgId, tool)
    if (!found.ok) return fail(found.code, `${tool}: ${found.message}`)
    known.set(tool, { tier: found.tier, inputSchema: found.inputSchema })
  }
  const wanted: Wanted = apps.map((app) => ({
    appId: app.id,
    tools: [...bySlug.get(app.slug)!]
      .sort()
      .map((tool) => ({ tool, ...known.get(tool)! })),
  }))
  const given = apps.every(
    (app, i) =>
      app.fixerTools &&
      wanted[i]!.tools.every((tool) =>
        app.allowedTools.some(
          (row) => row.tool === tool.tool && unchanged(row, tool),
        ),
      ),
  )
  if (given) return ok({ proposal: null })
  return db.$transaction(async (tx) => {
    // One at a time, and never beside a disconnect, which ends them all.
    const row = await held(tx, orgId)
    if (!row?.tokensBox) return fail("CONFLICT", pcpErrors.notConnected)
    const ids = wanted.map((one) => one.appId)
    if (!(await heldLive(tx, orgId, ids))) {
      return fail("NOT_FOUND", pcpErrors.noApp)
    }
    const waiting = await tx.toolProposal.findMany({ where: { orgId } })
    const before = waiting.find((one) =>
      sameWish(wantedSchema.parse(one.apps), wanted),
    )
    if (before) return ok({ proposal: before.id })
    if (waiting.length >= WAITING_MAX) {
      return fail("CONFLICT", pcpErrors.manyProposals)
    }
    const { id } = await tx.toolProposal.create({
      data: { orgId, apps: wanted, ...proposedBy(by) },
    })
    return ok({ proposal: id })
  }, LOCK)
}

/**
 * Those that wait, as their page shows them: whole, or not at all. One with an
 * app that is not in use is left out, as there is no yes to a part.
 */
export async function toolProposals(
  db: Db,
  where: { orgId: string } | { id: string },
) {
  const rows = await db.toolProposal.findMany({
    where,
    include: { org: { select: { id: true, slug: true } } },
    orderBy: { proposedAt: "asc" },
  })
  const wanted = rows.map((row) => wantedSchema.parse(row.apps))
  const apps = await db.app.findMany({
    where: { id: { in: wanted.flat().map((one) => one.appId) }, ...LIVE },
    include: { repos: { include: { repo: { select: { private: true } } } } },
  })
  return rows.flatMap((row, i) => {
    const its = wanted[i]!.flatMap(({ appId, tools }) => {
      const app = apps.find((one) => one.id === appId)
      if (!app) return []
      return {
        slug: app.slug,
        name: app.name,
        /** Its fixers may ask already. */
        enabled: app.fixerTools,
        /** Whether all of its repositories are. Null: not known. */
        private: allPrivate(app.repos.map(({ repo }) => repo.private)),
        tools: tools.map(({ tool, tier }) => ({ tool, tier })),
      }
    })
    if (its.length < wanted[i]!.length) return []
    return { ...said(row), org: row.org, apps: its }
  })
}

/** A person says yes to all of a request. Only from a browser. */
export async function approveTools(
  db: Db,
  { orgId, proposal: id }: { orgId: string; proposal: string },
): Promise<Result<object>> {
  const row = await db.toolProposal.findFirst({ where: { id, orgId } })
  if (!row) return fail("NOT_FOUND", pcpErrors.requestOver)
  const wanted = wantedSchema.parse(row.apps)
  const tools = new Map(
    wanted.flatMap((one) =>
      one.tools.map((tool) => [tool.tool, tool] as const),
    ),
  )
  // The yes is for each tool as the page showed it.
  for (const [name, before] of tools) {
    const found = await allowable(db, orgId, name)
    const passes =
      !found.ok && (found.code === "UNAVAILABLE" || found.code === "CONFLICT")
    if (passes) return found
    if (!found.ok || !unchanged(before, found)) {
      await db.toolProposal.deleteMany({ where: { id } })
      return fail("CONFLICT", pcpErrors.requestChanged)
    }
  }
  return db.$transaction(async (tx) => {
    const connection = await held(tx, orgId)
    if (!connection?.tokensBox) {
      return fail("CONFLICT", pcpErrors.notConnected)
    }
    const ids = wanted.map((one) => one.appId)
    const live = await heldLive(tx, orgId, ids)
    const { count } = await tx.toolProposal.deleteMany({ where: { id } })
    if (count === 0 || !live) return fail("NOT_FOUND", pcpErrors.requestOver)
    await tx.app.updateMany({
      where: { id: { in: ids } },
      data: { fixerTools: true },
    })
    for (const { appId, tools: its } of wanted) {
      for (const { tool, ...as } of its) await allow(tx, appId, tool, as)
    }
    return ok({})
  }, LOCK)
}

/** Either kind. */
export async function discardProposal(
  db: Db,
  { orgId, proposal: id }: { orgId: string; proposal: string },
): Promise<Result<{ proposal: string }>> {
  const where = { where: { id, orgId } }
  const pcp = await db.pcpProposal.deleteMany(where)
  const tools = await db.toolProposal.deleteMany(where)
  return pcp.count + tools.count > 0
    ? ok({ proposal: id })
    : fail("NOT_FOUND", pcpErrors.requestOver)
}
