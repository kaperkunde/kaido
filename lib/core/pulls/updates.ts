import type { Db } from "@/lib/db"
import type { PullRun } from "@/lib/generated/prisma/client"
import { UPDATE } from "@/lib/strings/pulls"

import { careForSome, failingUpdate, ruleCapReached } from "./care"
import { listOpenPulls } from "./list"
import { clean, storedPulls } from "./snapshot"
import { isUpdate } from "./update"

/**
 * A dependency bot's update whose checks failed goes to the fixer within
 * minutes, not at the scheduled look (./care): nobody else will work on it. Its
 * session also says whether the update should be made at all. It can put it on
 * hold until something else is there, which ends by itself; to ignore the
 * version is asked of a person (`closeWhy`).
 */

export async function fixUpdates(db: Db, now: Date): Promise<void> {
  await endUpdateHolds(db, now)
  const repos = await db.repo.findMany({
    where: {
      fixingEnabled: true,
      connection: { provider: "github" },
      org: { pullCare: true },
    },
    select: {
      id: true,
      orgId: true,
      org: { select: { pullRunsPerDay: true } },
      pullRequestSnapshot: { select: { items: true } },
    },
  })
  const due = repos.filter((repo) =>
    storedPulls(repo.pullRequestSnapshot?.items).some(failingUpdate),
  )
  for (const { id: repoId, orgId, org } of due) {
    try {
      if (await ruleCapReached(db, orgId, now, org.pullRunsPerDay)) continue
      const filter = { repoId, limit: 0 }
      const { toUpdate } = await listOpenPulls(db, orgId, filter, now)
      const heads = new Map(toUpdate.map((pull) => [pull.number, pull.head]))
      if (heads.size > 0) {
        await careForSome(db, repoId, { heads, fits: failingUpdate }, now)
      }
    } catch (error) {
      // Only the class of error: a message may carry a title.
      console.error(
        "[pulls] failing updates not taken up",
        error instanceof Error ? error.name : "error",
      )
    }
  }
}

/** Whether a dependency bot opened the pull request of a run. */
export async function runsOnUpdate(
  db: Db,
  { repoId, prNumber }: Pick<PullRun, "repoId" | "prNumber">,
): Promise<boolean> {
  const row = await db.pullRequestSnapshot.findUnique({ where: { repoId } })
  return storedPulls(row?.items).some(
    (pull) => pull.number === prNumber && isUpdate(pull),
  )
}

/** `why`: until what, in the fixer's words. A person's own hold stays. */
export async function holdUpdate(
  db: Db,
  { repoId, prNumber, title }: PullRun,
  why: string,
  now: Date,
): Promise<void> {
  await db.pullHold.createMany({
    data: [
      {
        repoId,
        prNumber,
        byName: UPDATE.fixer,
        why,
        title: clean(title, 300),
        at: now,
      },
    ],
    skipDuplicates: true,
  })
}

/** Those of the fixer, once it is another update or works after all. */
async function endUpdateHolds(db: Db, now: Date): Promise<void> {
  const holds = await db.pullHold.findMany({
    where: { title: { not: null } },
    include: {
      repo: { select: { pullRequestSnapshot: { select: { items: true } } } },
    },
  })
  for (const { repoId, prNumber, title, at, repo } of holds) {
    const pull = storedPulls(repo.pullRequestSnapshot?.items).find(
      ({ number }) => number === prNumber,
    )
    if (!pull || at > now) continue
    const works = pull.checks === "passed" && pull.conflicts === false
    if (pull.title === title && !works) continue
    // Not one that a person put there meanwhile.
    await db.pullHold.deleteMany({ where: { repoId, prNumber, title } })
  }
}
