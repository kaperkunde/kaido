import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { ForgeCheckRun } from "@/lib/core/contracts/forge"
import { forgeFor } from "@/lib/core/forge"
import type { Db } from "@/lib/db"
import { SETUP } from "@/lib/strings/fix"

/** A repository's limit for one check (`Repo.checkMinutes`). */
export const CHECK_MINUTES = { min: 10, usual: 60, max: 24 * 60 }

/** Of each kind, so many of the last commits Kaido knows are read. */
const LAST = 4

export type CheckLimit = {
  minutes: number
  /** The slowest check that passed. Its name is untrusted. */
  slowest: { name: string; minutes: number }
}

/** Twice what the slowest took, and never less than what is usual. */
export function limitFrom(runs: ForgeCheckRun[]): CheckLimit | null {
  const [slowest] = runs
    .flatMap(({ name, state, skipped, startedAt, finishedAt }) =>
      state === "passed" && !skipped && startedAt && finishedAt
        ? [{ name, minutes: Math.ceil((+finishedAt - +startedAt) / 60_000) }]
        : [],
    )
    .sort((a, b) => b.minutes - a.minutes)
  if (!slowest) return null
  const twice = Math.ceil((slowest.minutes * 2) / 15) * 15
  const { usual, max } = CHECK_MINUTES
  return { minutes: Math.min(max, Math.max(usual, twice)), slowest }
}

/**
 * A limit from how long checks took on the last commits of batches, fixes and
 * pull request runs, and on the branches fixes start from and go into.
 */
export async function suggestCheckLimit(
  db: Db,
  { orgId, repoId }: { orgId: string; repoId: string },
): Promise<Result<CheckLimit>> {
  const stored = await db.repo.findFirst({ where: { id: repoId, orgId } })
  if (!stored) return fail("NOT_FOUND", "That repository does not exist.")
  const linked = await forgeFor(db, repoId)
  if (!linked.ok) return linked
  const [batches, fixes, pulls] = await Promise.all([
    db.mergeBatch.findMany({
      where: { repoId, sha: { not: null } },
      orderBy: { createdAt: "desc" },
      take: LAST,
      select: { sha: true },
    }),
    db.fixRun.findMany({
      where: { repoId, headSha: { not: null }, prNumber: { not: null } },
      orderBy: { updatedAt: "desc" },
      take: LAST,
      select: { headSha: true },
    }),
    db.pullRun.findMany({
      where: { repoId },
      orderBy: { updatedAt: "desc" },
      take: LAST,
      select: { headSha: true },
    }),
  ])
  const refs = new Set(
    [
      stored.baseBranch,
      stored.targetBranch,
      ...batches.map(({ sha }) => sha),
      ...fixes.map(({ headSha }) => headSha),
      ...pulls.map(({ headSha }) => headSha),
    ].filter((ref) => ref !== null),
  )
  const read = await Promise.all(
    [...refs].map((ref) => linked.forge.getChecks(linked.repo, ref)),
  )
  // A commit can be gone by now: one that is read is enough.
  const found = limitFrom(read.flatMap((one) => (one.ok ? one.runs : [])))
  if (found) return ok(found)
  const refused = read.find((one) => !one.ok && one.code !== "NOT_FOUND")
  return refused && !refused.ok ? refused : fail("CONFLICT", SETUP.noTimes)
}
