import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"

import { fixerById, fixerIdOf, INSTALL } from "./fixer"
import { UNFINISHED_STATES } from "./states"

/**
 * Sessions that a run has left and that may still be at work: they are stopped
 * and put away. Where the provider does not answer, the session is kept as a
 * row (`LeftSession`) and tried again, whatever becomes of the run meanwhile.
 */

const MINUTE = 60_000
const AGAIN_MS = 10 * MINUTE
/** No session works that long, so what is left then is over. */
const FORGET_MS = 7 * 24 * 60 * MINUTE
/** In one tick: each can wait for a provider that is down. */
const AT_ONCE = 5

type Left = { fixerId: string; sessionId: string }

/** False: its provider did not answer, or could not act on it now. */
async function stopped(db: Db, { fixerId, sessionId }: Left): Promise<boolean> {
  const fixer = await fixerById(db, fixerId)
  const status = await fixer.status()
  if (!status.ok || !status.signedIn) return false
  const stop = await fixer.stop(sessionId)
  const archive = await fixer.archive(sessionId)
  // Refused: it is gone, or over already.
  return [stop, archive].every(
    (result) => result.ok || result.code !== "UNAVAILABLE",
  )
}

/** The run goes on without this session, or is over: it must not work on. */
export async function endSession(
  db: Db,
  run: Pick<FixRun, "sessionId" | "fixerId">,
  now: Date,
): Promise<void> {
  if (!run.sessionId) return
  const left = { fixerId: fixerIdOf(run), sessionId: run.sessionId }
  // Stored before the call, so that a crash during it loses nothing.
  await db.leftSession.upsert({
    where: { fixerId_sessionId: left },
    create: { ...left, createdAt: now, triedAt: now },
    update: { triedAt: now },
  })
  if (await stopped(db, left)) await db.leftSession.deleteMany({ where: left })
}

/** A run went back to it after all. */
const inUse = async (db: Db, { fixerId, sessionId }: Left): Promise<boolean> =>
  (await db.fixRun.count({
    where: {
      sessionId,
      state: { in: UNFINISHED_STATES },
      OR: [{ fixerId }, ...(fixerId === INSTALL ? [{ fixerId: null }] : [])],
    },
  })) > 0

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
    if (await stopped(db, left)) await db.leftSession.deleteMany({ where })
  }
}
