import type { Fixer } from "@/lib/core/contracts/fixer"
import { movePull, PULL_FINAL } from "@/lib/core/pulls/store"
import type { Db } from "@/lib/db"
import type {
  FixRun,
  PullRun,
  TriageSession,
} from "@/lib/generated/prisma/client"
import { LEFT } from "@/lib/strings/fix"

import { fixerById, fixerIdOf, fixerOf, INSTALL } from "./fixer"
import { UNFINISHED_STATES } from "./states"
import { move } from "./store"

/**
 * Sessions that a run has left and that may still be at work: they are stopped
 * and put away. Where the provider does not answer, or cannot end a turn, the
 * session is kept as a row (`LeftSession`) and tried again, whatever becomes of
 * the run meanwhile. While one is known to work, no other session starts on the
 * same issue or pull request (`leftAtWork`).
 */

const MINUTE = 60_000
const AGAIN_MS = 10 * MINUTE
/** No session works that long, so what is left then is over. */
const FORGET_MS = 7 * 24 * 60 * MINUTE
/** Nor does a turn: after this nobody waits for one any more. */
const TURN_MS = 6 * 60 * MINUTE
/** In one tick: each can wait for a provider that is down. */
const AT_ONCE = 5

type Left = { fixerId: string; sessionId: string }
type Run = FixRun | PullRun

/** "silent": its provider did not answer, or could not act on it now. */
type End = "over" | "works" | "silent"

/** Ends its turn, and looks for itself where the provider does not say so. */
async function halt(
  fixer: Fixer,
  sessionId: string,
  archives: boolean,
): Promise<End> {
  const stop = await fixer.stop(sessionId)
  const archive = archives ? await fixer.archive(sessionId) : null
  // Refused: it is gone, or over already.
  if (
    [stop, archive].some(
      (result) => result && !result.ok && result.code === "UNAVAILABLE",
    )
  ) {
    return "silent"
  }
  if (!stop.ok || stop.acknowledged !== false) return "over"
  const poll = await fixer.poll(sessionId)
  if (!poll.ok) return poll.code === "UNAVAILABLE" ? "silent" : "over"
  // It lost sight of the turn: tried again, but nobody waits for it.
  if (poll.state === "unknown") return "silent"
  return poll.state === "working" ? "works" : "over"
}

async function putAway(db: Db, { fixerId, sessionId }: Left): Promise<End> {
  const fixer = await fixerById(db, fixerId)
  const status = await fixer.status()
  if (!status.ok || !status.signedIn) return "silent"
  return halt(fixer, sessionId, true)
}

/** The turn of a session that its run keeps. True: it may work on. */
export async function stopSession(db: Db, run: Run): Promise<boolean> {
  if (!run.sessionId) return false
  const fixer = await fixerOf(db, run)
  return (await halt(fixer, run.sessionId, false)) === "works"
}

/**
 * The run goes on without this session, or is over: it must not work on. True:
 * it does, as far as its provider says.
 */
export async function endSession(
  db: Db,
  run: Run | TriageSession,
  now: Date,
): Promise<boolean> {
  if (!run.sessionId) return false
  const left = { fixerId: fixerIdOf(run), sessionId: run.sessionId }
  // One that triages pushes nothing, so no run has to wait for it.
  const work =
    "prNumber" in run
      ? {
          repoId: run.repoId,
          issueId: "issueId" in run ? run.issueId : null,
          prNumber: run.prNumber,
        }
      : {}
  // Stored before the call, so that a crash during it loses nothing.
  await db.leftSession.upsert({
    where: { fixerId_sessionId: left },
    create: { ...left, ...work, createdAt: now, triedAt: now },
    update: { ...work, createdAt: now, triedAt: now },
  })
  const end = await putAway(db, left)
  if (end === "over") await db.leftSession.deleteMany({ where: left })
  return end === "works"
}

/** On the run's timeline, for who stopped it: the session may work on. */
export async function noteWorks(db: Db, { id, ...run }: Run, now: Date) {
  const where = { id }
  if ("issueId" in run) {
    const current = await db.fixRun.findUnique({ where })
    if (current) await move(db, current, {}, now, LEFT.mayWork, LEFT.why)
    return
  }
  const current = await db.pullRun.findUnique({ where })
  if (current) await movePull(db, current, {}, now, LEFT.mayWork, LEFT.why)
}

/** A run went back to it after all. */
async function inUse(db: Db, { fixerId, sessionId }: Left): Promise<boolean> {
  const where = {
    sessionId,
    OR: [{ fixerId }, ...(fixerId === INSTALL ? [{ fixerId: null }] : [])],
  }
  return (
    (await db.fixRun.count({
      where: { ...where, state: { in: UNFINISHED_STATES } },
    })) > 0 ||
    (await db.pullRun.count({
      where: { ...where, state: { notIn: PULL_FINAL } },
    })) > 0
  )
}

/**
 * Whether a session that another run left, or this one, still works on the same
 * issue or pull request: what it pushes would get between a second one's. One
 * whose provider does not answer holds up nobody.
 */
export async function leftAtWork(
  db: Db,
  run: Run,
  now: Date,
): Promise<boolean> {
  const rows = await db.leftSession.findMany({
    where: {
      repoId: run.repoId,
      createdAt: { gt: new Date(now.getTime() - TURN_MS) },
      OR: [
        ...("issueId" in run ? [{ issueId: run.issueId }] : []),
        ...(run.prNumber === null ? [] : [{ prNumber: run.prNumber }]),
      ],
    },
  })
  for (const { id, ...left } of rows) {
    if (await inUse(db, left)) continue
    const end = await putAway(db, left)
    if (end === "works") return true
    if (end === "over") await db.leftSession.deleteMany({ where: { id } })
  }
  return false
}

/** Tries again what could not be stopped. */
export async function endLeftSessions(db: Db, now: Date): Promise<void> {
  const rows = await db.leftSession.findMany({
    where: { triedAt: { lte: new Date(now.getTime() - AGAIN_MS) } },
    orderBy: { triedAt: "asc" },
    take: AT_ONCE,
  })
  for (const { id, createdAt, ...left } of rows) {
    const where = { id }
    const over = now.getTime() - createdAt.getTime() > FORGET_MS
    if (over || (await inUse(db, left))) {
      await db.leftSession.deleteMany({ where })
      continue
    }
    await db.leftSession.updateMany({ where, data: { triedAt: now } })
    if ((await putAway(db, left)) === "over") {
      await db.leftSession.deleteMany({ where })
    }
  }
}
