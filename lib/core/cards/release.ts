import { listOpenPulls } from "@/lib/core/pulls/list"
import { storedPulls } from "@/lib/core/pulls/snapshot"
import type { Db } from "@/lib/db"

/** Branches that release tools and people open such a pull request from. */
const RELEASES = /^(?:changeset-release\/|release-please-|releases?[/-])/i

/** The open pull request that releases, if that one waits for a person. */
export async function releasePull(
  db: Db,
  orgId: string,
  repoId: string,
  now: Date,
): Promise<{ repoId: string; repo: string; number: number } | null> {
  const row = await db.pullRequestSnapshot.findFirst({
    where: { repoId, repo: { orgId } },
    select: { items: true },
  })
  const releases = storedPulls(row?.items).filter(
    ({ head, ownBranch }) => ownBranch && RELEASES.test(head),
  )
  if (releases.length === 0) return null
  const { all } = await listOpenPulls(db, orgId, { repoId }, now)
  const asks = all.find(
    ({ number, needsYou }) =>
      needsYou && releases.some((pull) => pull.number === number),
  )
  return asks ? { repoId, repo: asks.repo, number: asks.number } : null
}
