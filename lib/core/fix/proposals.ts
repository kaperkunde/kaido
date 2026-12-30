import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Db } from "@/lib/db"
import { FIXERS } from "@/lib/strings/fixers"

import { answers, look, saveFixer } from "./connection"
import { fixerOfRow } from "./fixer"
import {
  isInstallUrl,
  problemOf,
  providerUrl,
  type ConnectProblem,
} from "./providers"

/**
 * Session providers somebody asked to connect, mostly an agent. A proposal is
 * an address and no more: Kaido sends nothing there, and no run can get it,
 * until an admin connects it with its token in the browser (`connectFixer`,
 * which also ends the proposal).
 */

const WAITING_MAX = 10

export type Proposed = {
  /** The provider that already has this address. */
  provider: string | null
  /** Null: that one works, so there is nothing to do. */
  proposal: string | null
  /** Why the last try to connect it failed. */
  problem: ConnectProblem | null
}

export async function proposeFixer(
  db: Db,
  input: { url: string; by: string; throughMcp: boolean; now: Date },
): Promise<Result<Proposed>> {
  const url = providerUrl(input.url)
  if (!url) return fail("INVALID", FIXERS.badUrl, { field: "url" })
  if (isInstallUrl(url)) {
    return fail("CONFLICT", FIXERS.alreadyInstall, { field: "url" })
  }
  const row = await db.fixerConnection.findFirst({ where: { url } })
  if (row) {
    const seen = await look(fixerOfRow(row), input.now)
    await saveFixer(db, row.id, seen)
    if (answers(seen)) {
      return ok({ provider: row.id, proposal: null, problem: null })
    }
  }
  const provider = row?.id ?? null
  const before = await db.fixerProposal.findUnique({ where: { url } })
  if (before) {
    const problem = problemOf(before.problem)
    return ok({ provider, proposal: before.id, problem })
  }
  if ((await db.fixerProposal.count()) >= WAITING_MAX) {
    return fail("CONFLICT", FIXERS.manyProposals)
  }
  const { id } = await db.fixerProposal.upsert({
    where: { url },
    create: {
      url,
      proposedByName: input.by,
      proposedViaMcp: input.throughMcp,
      proposedAt: input.now,
    },
    update: {},
  })
  return ok({ provider, proposal: id, problem: null })
}

export async function fixerProposals(db: Db) {
  const [rows, connected] = await Promise.all([
    db.fixerProposal.findMany({ orderBy: { proposedAt: "asc" } }),
    db.fixerConnection.findMany({ select: { id: true, url: true } }),
  ])
  return rows.map((row) => ({
    id: row.id,
    url: row.url,
    provider: connected.find(({ url }) => url === row.url)?.id ?? null,
    proposedBy: row.proposedByName,
    throughAgent: row.proposedViaMcp,
    proposedAt: row.proposedAt.toISOString(),
    problem: problemOf(row.problem),
  }))
}

export async function discardProposal(
  db: Db,
  id: string,
): Promise<Result<{ proposal: string }>> {
  const { count } = await db.fixerProposal.deleteMany({ where: { id } })
  return count > 0 ? ok({ proposal: id }) : fail("NOT_FOUND", FIXERS.noProposal)
}
