import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Db } from "@/lib/db"
import { CLOSE, MERGE, PULL_RUN, PULLS } from "@/lib/strings/pulls"

import { fixClaim } from "./claims"
import { markPullsStale } from "./read"
import { look, stopPullRun } from "./run"
import { storedPulls } from "./snapshot"
import { activeKey, movePull } from "./store"

/**
 * Closing a pull request without a merge. The fixer or Renovate can say that
 * it has no use any more; only a person closes it. Its branch stays.
 */

export async function closePull(
  db: Db,
  input: {
    orgId: string
    repoId: string
    number: number
    /** The head commit the person saw. */
    head: string
    by: string
    mcp: boolean
    now: Date
  },
): Promise<Result<{ already: boolean }>> {
  const { repoId, number, now } = input
  const repo = await db.repo.findFirst({
    where: { id: repoId, orgId: input.orgId },
    include: { connection: { select: { provider: true } } },
  })
  if (!repo) return fail("NOT_FOUND", MERGE.noRepo)
  if (repo.connection.provider !== "github") {
    return fail("INVALID", CLOSE.github)
  }
  const seen = await look(db, { repoId, prNumber: number })
  if (!seen.ok) return seen
  const { pr, linked, sha } = seen
  if (pr.merged) return fail("CONFLICT", MERGE.merged)
  const already = pr.state === "closed"
  if (!already) {
    if (sha !== input.head) return fail("CONFLICT", MERGE.changed)
    const claimed = await fixClaim(db, repoId, { number, head: pr.head })
    if (claimed) return fail("CONFLICT", PULL_RUN.claimed(claimed.number))
    const active = await db.pullRun.findUnique({
      where: { activeKey: activeKey(repoId, number) },
      select: { id: true },
    })
    if (active) {
      const stopped = await stopPullRun(
        db,
        active.id,
        input.orgId,
        input.by,
        now,
      )
      if (!stopped.ok && stopped.reason === "busy") {
        return fail("CONFLICT", PULLS.busy)
      }
    }
    const closed = await linked.forge.closePullRequest(linked.repo, number)
    if (!closed.ok) return closed
    const last = await db.pullRun.findFirst({
      where: { repoId, prNumber: number },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    })
    const by = PULL_RUN.by(input.by, input.mcp)
    if (last) await movePull(db, last, {}, now, CLOSE.closed, by)
  }
  // Off the screen at once, not only at the next read.
  const list = await db.pullRequestSnapshot.findUnique({ where: { repoId } })
  if (list) {
    await db.pullRequestSnapshot.updateMany({
      where: { repoId, readAt: list.readAt },
      data: {
        items: storedPulls(list.items).filter((row) => row.number !== number),
      },
    })
  }
  await markPullsStale(db, repoId, now)
  return ok({ already })
}
