import { cardOfIssue, pullPage } from "@/lib/core/cards/read"
import { fixerCard } from "@/lib/core/cards/fixer"
import { pauseView } from "@/lib/core/fix/usage"
import { getDb } from "@/lib/db"
import { currentOrg, requireAdmin } from "@/lib/server/session"

import { WorkCard } from "./work-card"

/** The card of one issue, or nothing where there is no such issue. */
export async function IssueCard({
  number,
  page,
}: {
  number: number
  page?: boolean
}) {
  const org = await currentOrg(await requireAdmin())
  const card = org && (await cardOfIssue(getDb(), org.id, number))
  return card && <WorkCard card={card} page={page} />
}

/** The card of one pull request that Kaido knows of. */
export async function PullCard({
  repoId,
  number,
}: {
  repoId: string
  number: number
}) {
  const org = await currentOrg(await requireAdmin())
  const found = org && (await pullPage(getDb(), org.id, { repoId, number }))
  return found && <WorkCard card={found.card} />
}

/**
 * The fixer while it is paused. With `issueId` only where that issue's fix
 * waits for it.
 */
export async function FixerCard({ issueId }: { issueId?: string }) {
  await requireAdmin()
  const db = getDb()
  const pause = await pauseView(db, new Date())
  if (!pause) return null
  if (
    issueId &&
    (await db.fixRun.count({
      where: { issueId, state: { in: ["queued", "starting"] } },
    })) === 0
  ) {
    return null
  }
  return <WorkCard card={fixerCard(pause)} />
}
