import { WorkCards } from "@/components/cards/work-card"
import { listPullCards } from "@/lib/core/cards/read"
import { getDb } from "@/lib/db"
import { requireAdmin } from "@/lib/server/session"

import { KeepFresh } from "./keep-fresh"

/**
 * The open pull requests of an issue's fix runs, or of one run, and those that
 * they wait for. The page has
 * checked that it is the organization's. Nothing when none is open.
 */
export async function LinkedPulls(
  where: { issueId: string } | { fixRunId: string },
) {
  await requireAdmin()
  const db = getDb()
  const runs = await db.fixRun.findMany({
    where: {
      ...("issueId" in where
        ? { issueId: where.issueId }
        : { id: where.fixRunId }),
      OR: [{ prNumber: { not: null } }, { waitingForPull: { not: null } }],
    },
    select: {
      orgId: true,
      repoId: true,
      prNumber: true,
      waitingForPull: true,
    },
  })
  const wanted = new Map(
    runs.flatMap(({ orgId, repoId, prNumber, waitingForPull }) =>
      [prNumber, waitingForPull].flatMap((number) =>
        number === null
          ? []
          : [[`${repoId}#${number}`, { orgId, repoId, number }] as const],
      ),
    ),
  )
  const found = await Promise.all(
    [...wanted.values()].map(({ orgId, repoId, number }) =>
      listPullCards(db, orgId, { repoId, number }),
    ),
  )
  const cards = found.flatMap((list) => list.cards)
  if (cards.length === 0) return null
  return (
    <>
      <KeepFresh />
      <WorkCards cards={cards} />
    </>
  )
}
