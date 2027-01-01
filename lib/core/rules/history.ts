import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { ActionCtx } from "@/lib/core/contracts/action"
import { clientName } from "@/lib/core/mcp-client"
import type { Db } from "@/lib/db"
import type { Prisma } from "@/lib/generated/prisma/client"
import type { RuleKind } from "@/lib/generated/prisma/enums"

/**
 * What the team tells triage and the fixer in its own words, and every change
 * to it. Each of these texts is written here only, so that none is lost.
 */

/** Which text: the organization's, or with an id that app's or repository's. */
export type RuleRef = { orgId: string } & (
  | { kind: RuleKind; appId?: null; repoId?: null }
  | { kind: "triage" | "pulls"; appId: string; repoId?: null }
  | { kind: "fixer"; repoId: string; appId?: null }
)

/** Who changed it, as it is kept: the names stay when the person is gone. */
export type Author = { byName: string; viaMcp: boolean; client: string | null }

export const authorOf = async (ctx: ActionCtx): Promise<Author> => ({
  byName: ctx.admin.name,
  viaMcp: ctx.door === "mcp",
  client: ctx.clientId ? await clientName(ctx.db, ctx.clientId) : null,
})

const ORG_TEXT = {
  triage: "rules",
  fixer: "fixInstructions",
  pulls: "pullRule",
} as const
const APP_TEXT = { triage: "rules", pulls: "pullRule" } as const

/** The text that holds, in a row nobody else changes until `tx` ends. */
async function lockedText(
  tx: Prisma.TransactionClient,
  ref: RuleRef,
): Promise<string> {
  if (ref.repoId) {
    await tx.$queryRaw`SELECT "id" FROM "Repo" WHERE "id" = ${ref.repoId} FOR UPDATE`
    const where = { id: ref.repoId, orgId: ref.orgId }
    return (await tx.repo.findUniqueOrThrow({ where })).fixerInstructions
  }
  if (ref.appId) {
    await tx.$queryRaw`SELECT "id" FROM "App" WHERE "id" = ${ref.appId} FOR UPDATE`
    const where = { id: ref.appId, orgId: ref.orgId }
    return (await tx.app.findUniqueOrThrow({ where }))[APP_TEXT[ref.kind]]
  }
  await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${ref.orgId} FOR UPDATE`
  const where = { id: ref.orgId }
  return (await tx.organization.findUniqueOrThrow({ where }))[
    ORG_TEXT[ref.kind]
  ]
}

/** Forms send other line ends than MCP: those alone are no change. */
const sameEnds = (text: string) => text.replace(/\r\n/g, "\n")

/** Writes the text and keeps the one before. The same text is no change. */
export async function setRules(
  tx: Prisma.TransactionClient,
  ref: RuleRef,
  written: string,
  by: Author,
  undoOf?: string,
): Promise<void> {
  const before = await lockedText(tx, ref)
  const after = sameEnds(written)
  if (after === sameEnds(before)) return
  if (ref.repoId) {
    await tx.repo.update({
      where: { id: ref.repoId },
      data: { fixerInstructions: after },
    })
  } else if (ref.appId) {
    await tx.app.update({
      where: { id: ref.appId },
      data: { [APP_TEXT[ref.kind]]: after },
    })
  } else {
    await tx.organization.update({
      where: { id: ref.orgId },
      data: { [ORG_TEXT[ref.kind]]: after },
    })
  }
  await tx.ruleChange.create({
    data: {
      orgId: ref.orgId,
      kind: ref.kind,
      appId: ref.appId,
      repoId: ref.repoId,
      before,
      after,
      undoOf,
      ...by,
    },
  })
}

export const saveRules = (
  db: Db,
  ref: RuleRef,
  written: string,
  by: Author,
  undoOf?: string,
) => db.$transaction((tx) => setRules(tx, ref, written, by, undoOf))

/**
 * Puts back the text from before a change. What changed later goes with it, and
 * stays in the history, as this does.
 */
export async function undoRuleChange(
  db: Db,
  input: { orgId: string; changeId: string; by: Author },
): Promise<Result<{ done: boolean }>> {
  const change = await db.ruleChange.findFirst({
    where: { id: input.changeId, orgId: input.orgId },
  })
  if (!change) return fail("NOT_FOUND", "That change does not exist.")
  // As setRules wrote it, so its ids fit its kind.
  await saveRules(db, change as RuleRef, change.before, input.by, change.id)
  return ok({ done: true })
}

export type RuleFilter = { kind?: RuleKind; appId?: string; repoId?: string }

/** The changes, newest first. `after`: the id of the last one already read. */
export async function ruleChanges(
  db: Db,
  orgId: string,
  { after, limit, ...filter }: RuleFilter & { after?: string; limit: number },
) {
  const org = await db.organization.findUniqueOrThrow({ where: { id: orgId } })
  const rows = await db.ruleChange.findMany({
    where: { orgId, ...filter },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    ...(after ? { cursor: { id: after }, skip: 1 } : {}),
    include: {
      app: { select: { slug: true, name: true, rules: true, pullRule: true } },
      repo: { select: { fullName: true, fixerInstructions: true } },
    },
  })
  const shown = rows.slice(0, limit)
  return {
    changes: shown.map(({ app, repo, ...row }) => {
      const now = repo
        ? repo.fixerInstructions
        : app
          ? app[row.kind === "pulls" ? "pullRule" : "rules"]
          : org[ORG_TEXT[row.kind]]
      return {
        id: row.id,
        at: row.createdAt.toISOString(),
        kind: row.kind,
        app: app && { slug: app.slug, name: app.name },
        repository: repo?.fullName ?? null,
        by: row.byName,
        viaMcp: row.viaMcp,
        client: row.client,
        before: row.before,
        after: row.after,
        undoOf: row.undoOf,
        inForce: row.after === now,
        canUndo: sameEnds(row.before) !== sameEnds(now),
      }
    }),
    next: rows.length > limit ? (shown.at(-1)?.id ?? null) : null,
  }
}
