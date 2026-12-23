import { advancePull } from "@/lib/core/pulls/run"
import { isOver, PULL_BUSY } from "@/lib/core/pulls/store"
import type { Db } from "@/lib/db"

import { advance } from "./machine"
import { wakeRepo } from "./queue"
import { BUSY_STATES, isFinal } from "./states"
import { giveTurnBack, mayStart } from "./usage"

/**
 * One job per repository: a pass works the run that holds the repository, or
 * the oldest one waiting, fix runs before pull request runs. So one repository's sessions go one at a time, fix
 * runs and pull request runs alike, and several repositories run side by side.
 * While the fixer is paused (`usage.ts`) none starts and none goes on.
 */

const OLDEST = [{ createdAt: "asc" as const }]

/** Its next step starts a session, or sends one on. */
const needsSession = (run: { state: string } | null) =>
  run?.state === "queued" || run?.state === "starting"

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
  // One that stopped on the usage limit is half done: it goes first.
  const held = { repoId, state: "queued" as const, limitedAt: { not: null } }
  if (!fix && !pull) {
    fix = await db.fixRun.findFirst({ where: held, orderBy: oldestFix })
  }
  if (!fix && !pull) {
    pull = await db.pullRun.findFirst({ where: held, orderBy: oldestPull })
  }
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
  const allowed =
    needsSession(fix) || needsSession(pull) ? await mayStart(db, now) : "yes"
  if (allowed === "no") return greenMerges(db, repoId, now)
  if (pull) return pullPass(db, pull.id, repoId, now, allowed === "turn")
  if (!fix) return "idle"
  await advance(db, fix, now)

  const after = await db.fixRun.findUnique({ where: { id: fix.id } })
  if (allowed === "turn" && after?.state !== "session_running") {
    await giveTurnBack(db, now)
  }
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

/** A pull request that is green by now needs no session to be merged. */
async function greenMerges(db: Db, repoId: string, now: Date): Promise<string> {
  const runs = await db.pullRun.findMany({
    where: { repoId, state: "queued", merge: true },
    orderBy: OLDEST,
    take: 5,
  })
  for (const run of runs) await advancePull(db, run, now, { session: false })
  return "paused"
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
  turn: boolean,
): Promise<string> {
  const run = await db.pullRun.findUniqueOrThrow({ where: { id } })
  await advancePull(db, run, now)
  const after = await db.pullRun.findUnique({ where: { id } })
  if (turn && after?.state !== "running") await giveTurnBack(db, now)
  if (!after) return "gone"
  if (isOver(after.state) && (await waiting(db, repoId))) {
    await wakeRepo(db, repoId, "next step")
  }
  return `pull request ${after.prNumber}: ${after.state}`
}
