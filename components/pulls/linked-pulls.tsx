import { listOpenPulls } from "@/lib/core/pulls/list"
import { getDb } from "@/lib/db"
import { requireAdmin } from "@/lib/server/session"

import { KeepFresh } from "./keep-fresh"
import { PullCards } from "./pull-cards"

/**
 * The open pull requests of an issue's fix runs, or of one run. The page has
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
      prNumber: { not: null },
    },
    distinct: ["repoId", "prNumber"],
    select: { orgId: true, repoId: true, prNumber: true },
  })
  const found = await Promise.all(
    runs.map(({ orgId, repoId, prNumber }) =>
      listOpenPulls(db, orgId, { repoId, number: prNumber! }),
    ),
  )
  const pulls = found.flatMap((list) => list.items)
  if (pulls.length === 0) return null
  return (
    <>
      <KeepFresh />
      <PullCards pulls={pulls} merge />
    </>
  )
}
