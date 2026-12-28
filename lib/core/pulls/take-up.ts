import { ownChecks } from "@/lib/core/batches/line"
import { lateUnderWay } from "@/lib/core/fix/late"
import { eventAt } from "@/lib/core/fix/store"
import type { Db } from "@/lib/db"
import type { PullRun } from "@/lib/generated/prisma/client"
import { PULL_RUN } from "@/lib/strings/pulls"

import { fixClaim } from "./claims"
import { readHold } from "./hold"
import { changed, look } from "./look"
import { advancePull } from "./run"
import { activeKey, movePull } from "./store"

/**
 * Merges that a version before stopped because their checks took too long. Now
 * such a merge stays asked (`goOnLate`), so these are taken up again: only what
 * a person pressed not long ago and nobody decided on since, and only once its
 * checks are in and it is its turn. Until then the run stays as it is, so that
 * the version before, which knows no turns, never finds many to merge at once.
 */

const LATE = PULL_RUN.notMerged(PULL_RUN.noResult)
const PRESSED_MS = 7 * 24 * 60 * 60_000
const LOOK_EVERY_MS = 10 * 60_000

/** Whether anything was decided since about it or the issues it is for. */
async function decidedSince(
  db: Db,
  run: PullRun,
  pressedAt: Date,
): Promise<boolean> {
  const { repoId, prNumber } = run
  const later = await db.pullRun.count({
    where: {
      repoId,
      prNumber,
      id: { not: run.id },
      OR: [{ activeKey: { not: null } }, { createdAt: { gt: run.createdAt } }],
    },
  })
  if (later > 0) return true
  const fixes = await db.fixRun.findMany({
    where: { repoId, OR: [{ prNumber }, { branch: run.headRef }] },
    select: {
      state: true,
      issue: {
        select: {
          status: true,
          closeReason: true,
          verdicts: {
            where: {
              kind: { in: ["hold", "close"] },
              OR: [
                { createdAt: { gt: pressedAt } },
                { decidedAt: { gt: pressedAt } },
              ],
            },
            select: { id: true },
          },
        },
      },
    },
  })
  return fixes.some(({ state, issue }) =>
    issue.status === "closed"
      ? // It can be in another branch by now, which closed the issue.
        issue.closeReason !== "fixed" || state !== "merged"
      : issue.verdicts.length > 0,
  )
}

async function isDue(db: Db, run: PullRun, now: Date): Promise<boolean> {
  const pressedAt = eventAt(run, PULL_RUN.asked) ?? run.createdAt
  if (now.getTime() - pressedAt.getTime() > PRESSED_MS) return false
  const repo = await db.repo.findUniqueOrThrow({ where: { id: run.repoId } })
  if (!repo.fixingEnabled || (await decidedSince(db, run, pressedAt))) {
    return false
  }
  const lane = { repoId: run.repoId, branch: run.baseRef }
  if (!repo.batching && (await lateUnderWay(db, lane, now))) return false
  const at = { number: run.prNumber, head: run.headRef }
  if (await fixClaim(db, run.repoId, at)) return false

  const seen = await look(db, run)
  if (!seen.ok) return false
  const { pr, linked, sha } = seen
  if (pr.merged || pr.mergeable === null) return false
  if (changed(pr, sha, run, run.headSha)) return false
  const read = await linked.forge.getChecks(linked.repo, run.headSha)
  if (!read.ok) return false
  const { runs, skipped } = ownChecks(repo, read.runs)
  if (
    runs.length === 0 ||
    skipped.length > 0 ||
    runs.some((check) => check.state === "pending") ||
    repo.requiredChecks.some((name) => !runs.some((row) => row.name === name))
  ) {
    return false
  }
  const standing = await linked.forge.readPullStanding(
    linked.repo,
    run.prNumber,
  )
  if (!standing.ok || standing.reopened) return false
  const held = await readHold(db, linked, {
    repoId: run.repoId,
    number: run.prNumber,
    head: run.headSha,
  })
  return held.ok && (held.why === null || held.why === run.acceptedHold)
}

export async function takeUpLate(db: Db, now: Date): Promise<void> {
  const runs = await db.pullRun.findMany({
    where: {
      state: "stopped",
      merge: true,
      // The rule can ask again by itself.
      mergeBy: { not: null },
      outcome: LATE,
      finishedAt: { gt: new Date(now.getTime() - PRESSED_MS) },
      updatedAt: { lte: new Date(now.getTime() - LOOK_EVERY_MS) },
    },
    orderBy: { updatedAt: "asc" },
    take: 20,
  })
  for (const run of runs) {
    try {
      const due = await isDue(db, run, now)
      const taken = await movePull(
        db,
        run,
        due
          ? {
              state: "checking",
              activeKey: activeKey(run.repoId, run.prNumber),
              blockedOn: PULL_RUN.noResult,
              stuck: { code: "late" },
              outcome: null,
              finishedAt: null,
            }
          : // Looked at: not again for a while.
            {},
        now,
      )
      // At once, so that the next one sees whose turn it is.
      if (due && taken) await advancePull(db, taken, now)
    } catch (error) {
      console.error(
        "[pulls] late merge not taken up",
        error instanceof Error ? error.name : "error",
      )
    }
  }
}
