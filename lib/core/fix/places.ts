import { PULL_BUSY } from "@/lib/core/pulls/store"
import { TRIAGE_BUSY } from "@/lib/core/review/session-queue"
import type { Db } from "@/lib/db"

import {
  holdsNoPlace,
  pullWaitsForMachine,
  waitsForMachine,
} from "./free-machine"
import { HELD } from "./pause-held"
import { BUSY_STATES, NOT_WAITING } from "./states"

/**
 * What holds one of a repository's places, oldest first: fix runs, pull request
 * runs, and triage by sessions.
 */
export async function busyRuns(db: Db, repoId: string) {
  const [fixes, pulls, triages] = await Promise.all([
    db.fixRun.findMany({
      where: {
        repoId,
        state: { in: BUSY_STATES },
        ...NOT_WAITING,
        NOT: { issue: HELD },
      },
      orderBy: [{ createdAt: "asc" }, { number: "asc" }],
    }),
    db.pullRun.findMany({
      where: { repoId, state: { in: PULL_BUSY } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
    db.triageSession.findMany({
      where: { repoId, state: { in: TRIAGE_BUSY } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
  ])
  return {
    fixes: fixes.filter((fix) => !holdsNoPlace(fix)),
    pulls,
    triages,
  }
}

/** Of these repositories, the ones with no free place, and how many they have. */
export async function fullRepos(
  db: Db,
  repoIds: string[],
): Promise<Map<string, number>> {
  if (repoIds.length === 0) return new Map()
  const repos = await db.repo.findMany({
    where: { id: { in: repoIds } },
    select: { id: true, parallelFixes: true },
  })
  const free = await Promise.all(repos.map(({ id }) => freePlaces(db, id)))
  return new Map(
    repos.flatMap(({ id, parallelFixes }, index) =>
      free[index]! > 0 ? [] : [[id, parallelFixes] as const],
    ),
  )
}

/**
 * How many more runs may start (`Repo.parallelFixes`). As many as there are
 * places may wait for a machine without holding one. Each one more holds one:
 * else every fix that starts puts more checks into a queue that does not move.
 */
export async function freePlaces(db: Db, repoId: string): Promise<number> {
  const repo = await db.repo.findUnique({
    where: { id: repoId },
    select: { parallelFixes: true },
  })
  const all = repo?.parallelFixes ?? 1
  const { fixes, pulls, triages } = await busyRuns(db, repoId)
  const [checked, looked] = await Promise.all([
    db.fixRun.findMany({
      where: { repoId, state: "waiting_ci", ...NOT_WAITING },
    }),
    db.pullRun.findMany({ where: { repoId, state: "checking" } }),
  ])
  const queued =
    checked.filter(waitsForMachine).length +
    // Only what the fixer pushed: the others' checks would run anyway.
    looked.filter(
      (pull) => pull.headSha !== pull.startSha && pullWaitsForMachine(pull),
    ).length
  const busy = fixes.length + pulls.length + triages.length
  return all - busy - Math.max(0, queued - all)
}
