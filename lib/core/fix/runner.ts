import { advancePull } from "@/lib/core/pulls/run"
import { isOver, PULL_BUSY } from "@/lib/core/pulls/store"
import type { Db } from "@/lib/db"

import { advance } from "./machine"
import { wakeRepo } from "./queue"
import { BUSY_STATES, isFinal } from "./states"

/**
 * One job per repository: a pass works the run that holds the repository, or
 * the oldest one waiting, fix runs before pull request runs. So one repository's sessions go one at a time, fix
 * runs and pull request runs alike, and several repositories run side by side.
 */

const OLDEST = [{ createdAt: "asc" as const }]

export async function fixPass(
  db: Db,
  repoId: string,
  now: Date,
): Promise<string> {
  const oldestFix = [...OLDEST, { number: "asc" as const }]
  const oldestPull = [...OLDEST, { id: "asc" as const }]
  let fix = await db.fixRun.findFirst({
    where: { repoId, state: { in: BUSY_STATES } },
    orderBy: oldestFix,
  })
  let pull = fix
    ? null
    : await db.pullRun.findFirst({
        where: { repoId, state: { in: PULL_BUSY } },
        orderBy: oldestPull,
      })
  if (!fix && !pull) {
    fix = await db.fixRun.findFirst({
      where: { repoId, state: "queued" },
      orderBy: oldestFix,
    })
    pull = await db.pullRun.findFirst({
      where: { repoId, state: "queued" },
      orderBy: oldestPull,
    })
    // Fix runs go first: many red pull requests must not hold them up.
    if (fix) pull = null
  }
  if (pull) return pullPass(db, pull.id, repoId, now)
  if (!fix) return "idle"
  await advance(db, fix, now)

  const after = await db.fixRun.findUnique({ where: { id: fix.id } })
  if (!after) return "gone"
  const freed =
    isFinal(after.state) ||
    after.state === "pr_open" ||
    after.state === "paused"
  const goOn =
    after.state !== fix.state &&
    (after.state === "starting" || after.state === "branch_pushed")
  // Anything that waits is looked at again by the next tick.
  if (goOn || (freed && (await waiting(db, repoId)))) {
    await wakeRepo(db, repoId, "next step")
  }
  return `run ${fix.number}: ${after.state}`
}

async function waiting(db: Db, repoId: string): Promise<boolean> {
  const where = { repoId, state: "queued" as const }
  return (
    (await db.fixRun.findFirst({ where })) !== null ||
    (await db.pullRun.findFirst({ where })) !== null
  )
}

/** A step of a pull request run. It wakes the queue itself when it ends. */
async function pullPass(
  db: Db,
  id: string,
  repoId: string,
  now: Date,
): Promise<string> {
  const run = await db.pullRun.findUniqueOrThrow({ where: { id } })
  await advancePull(db, run, now)
  const after = await db.pullRun.findUnique({ where: { id } })
  if (!after) return "gone"
  if (isOver(after.state) && (await waiting(db, repoId))) {
    await wakeRepo(db, repoId, "next step")
  }
  return `pull request ${after.prNumber}: ${after.state}`
}
