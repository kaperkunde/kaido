import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { confidentialPull } from "@/lib/core/fix/confidential"
import { plainBlock } from "@/lib/core/fix/note"
import { forgeFor } from "@/lib/core/forge"
import type { Db } from "@/lib/db"
import type { PullRun } from "@/lib/generated/prisma/client"
import { CLOSE, MERGE, OPINION, PULL_RUN, PULLS } from "@/lib/strings/pulls"

import { fixClaim } from "./claims"
import { listOpenPulls } from "./list"
import { changed, look } from "./look"
import { markPullsStale } from "./read"
import { storedPulls } from "./snapshot"
import { stopPullRun } from "./stop"
import { activeKey, movePull } from "./store"

/**
 * Closing a pull request without a merge. The fixer or Renovate can say that
 * it has no use any more. A person closes it, or Kaido where the fixer is sure
 * and nobody could want it kept. Its branch stays (but see
 * lib/core/branches/clean.ts).
 */

type Seen = Extract<Awaited<ReturnType<typeof look>>, { ok: true }>

/** Why Kaido does not close it without being asked, or null. */
export async function leftToPerson(
  db: Db,
  run: PullRun,
  { pr, linked, sha }: Seen,
): Promise<string | null> {
  if (!pr.ownBranch) return PULL_RUN.fork
  const moved = changed(pr, sha, run, run.headSha)
  if (moved) return moved
  const { repoId, prNumber } = run
  const kept = await db.pullRun.count({
    where: { repoId, prNumber, keep: true },
  })
  if (kept > 0) return CLOSE.kept
  const standing = await linked.forge.readPullStanding(linked.repo, prNumber)
  if (!standing.ok) return standing.message
  if (!standing.byTeam) return CLOSE.outside
  return standing.reopened ? CLOSE.reopened : null
}

export async function closePull(
  db: Db,
  input: {
    orgId: string
    repoId: string
    number: number
    /** The head commit that was looked at. */
    head: string
    /** The branch it went into then, where that has to be the same. */
    base?: string
    /** Who pressed, or the run whose session was sure. */
    by: string | PullRun
    mcp: boolean
    /** The person was told that Kaido recommends something else. */
    anyway?: boolean
    now: Date
  },
): Promise<Result<{ already: boolean }>> {
  const { repoId, number, by, now } = input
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
    if (sha !== input.head || (input.base ?? pr.base) !== pr.base) {
      return fail("CONFLICT", MERGE.changed)
    }
    if (typeof by !== "string") {
      const why = await leftToPerson(db, by, seen)
      if (why) return fail("CONFLICT", why)
    }
    // On screen the button asks. Another assistant is told to.
    if (typeof by === "string" && input.mcp && !input.anyway) {
      const { items } = await listOpenPulls(
        db,
        input.orgId,
        { repoId, number },
        now,
      )
      const [row] = items
      const { verdict, summary } = row?.opinion ?? {}
      if (row?.head === sha && verdict && verdict !== "close") {
        const why = OPINION.recommendsInstead(
          OPINION.verdict[verdict],
          summary ?? "",
        )
        return fail("CONFLICT", OPINION.confirmClose(why))
      }
    }
    const claimed = await fixClaim(db, repoId, { number, head: pr.head })
    if (claimed) return fail("CONFLICT", PULL_RUN.claimed(claimed.number))
    const active = await db.pullRun.findUnique({
      where: { activeKey: activeKey(repoId, number) },
      select: { id: true },
    })
    if (active) {
      // Somebody pressed Merge a moment ago.
      if (typeof by !== "string") return fail("CONFLICT", CLOSE.pressed)
      const stopped = await stopPullRun(db, active.id, input.orgId, by, now)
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
    if (last) {
      await movePull(
        db,
        last,
        last.closeWhy
          ? { state: "closed", outcome: CLOSE.because(last.closeWhy) }
          : {},
        now,
        CLOSE.closed,
        typeof by === "string" ? PULL_RUN.by(by, input.mcp) : CLOSE.byItself,
      )
    }
  }
  await showClosed(db, repoId, number, !already && typeof by !== "string", now)
  return ok({ already })
}

/**
 * On the screen at once, not only at the next read: gone for who pressed, and
 * with the reason where nobody did.
 */
export async function showClosed(
  db: Db,
  repoId: string,
  number: number,
  stays: boolean,
  now: Date,
): Promise<void> {
  const list = await db.pullRequestSnapshot.findUnique({ where: { repoId } })
  if (list) {
    await db.pullRequestSnapshot.updateMany({
      where: { repoId, readAt: list.readAt },
      data: {
        items: storedPulls(list.items).flatMap((row) =>
          row.number !== number
            ? [row]
            : stays
              ? [{ ...row, closed: true }]
              : [],
        ),
      },
    })
  }
  await markPullsStale(db, repoId, now)
}

/**
 * The fixer is sure that nothing useful is left in it: closed without a press,
 * with its reason on the pull request. Where anything speaks against that, or
 * the forge refuses, the button stays.
 */
export async function closeByItself(
  db: Db,
  run: PullRun,
  now: Date,
): Promise<void> {
  const closed = await closePull(db, {
    orgId: run.orgId,
    repoId: run.repoId,
    number: run.prNumber,
    head: run.headSha,
    by: run,
    mcp: false,
    now,
  })
  if (!closed.ok) {
    await movePull(db, run, {}, now, CLOSE.left, closed.message)
    return
  }
  if (closed.already) return
  const linked = await forgeFor(db, run.repoId)
  const posted = linked.ok
    ? await linked.forge.commentOnIssue(
        linked.repo,
        run.prNumber,
        // For a confidential issue the reason is in Kaido alone.
        (await confidentialPull(db, run))
          ? CLOSE.commentAlone
          : CLOSE.comment(plainBlock(run.closeWhy ?? "")),
      )
    : linked
  if (posted.ok) return
  const over = await db.pullRun.findUnique({ where: { id: run.id } })
  if (over) {
    await movePull(db, over, {}, now, CLOSE.noComment, posted.message)
  }
}
