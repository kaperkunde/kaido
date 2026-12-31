import type { Db, DbTx } from "@/lib/db"

/**
 * Which review runs still have a process at work on them, or sessions. That process says so
 * on the row while it works, so a run cut off by a restart is known within
 * minutes, and one that goes on in another container is left alone, however
 * long it takes.
 */

const BEAT_MS = 30 * 1000
/** Without a word for this long, its process is gone. */
const SILENT_MS = 3 * 60 * 1000
/** Runs of a version that did not say so are judged by their age. */
const OLD_RUN_MS = 60 * 60 * 1000
const OLD_SINGLE_MS = 10 * 60 * 1000

/** Sessions of it that are not over: they need no process to go on. */
const IN_LINE = {
  sessions: {
    some: {
      state: {
        in: ["queued" as const, "starting" as const, "running" as const],
      },
    },
  },
}

const CUT_OFF = "Kaido stopped in the middle of this triage."

export function aliveRuns(orgId: string, now: Date) {
  const since = (ms: number) => ({ gt: new Date(now.getTime() - ms) })
  return {
    orgId,
    finishedAt: null,
    OR: [
      { aliveAt: since(SILENT_MS) },
      IN_LINE,
      {
        aliveAt: null,
        trigger: { not: "single" as const },
        startedAt: since(OLD_RUN_MS),
      },
      {
        aliveAt: null,
        trigger: "single" as const,
        startedAt: since(OLD_SINGLE_MS),
      },
    ],
  }
}

/** Does the work of a run, and says meanwhile that it goes on. */
export async function whileAlive<T>(
  db: Db,
  runId: string,
  work: () => Promise<T>,
): Promise<T> {
  const beat = setInterval(() => {
    db.reviewRun
      .updateMany({
        where: { id: runId, finishedAt: null },
        data: { aliveAt: new Date() },
      })
      .catch((error: unknown) =>
        console.error(
          "[review] could not say that the run goes on",
          error instanceof Error ? error.name : "error",
        ),
      )
  }, BEAT_MS)
  try {
    return await work()
  } finally {
    clearInterval(beat)
  }
}

/**
 * Ends the organization's runs whose process is gone. Should one be at work
 * after all, it finds its run ended before its next issue, and stops.
 */
export async function endDeadRuns(db: DbTx, orgId: string, now: Date) {
  const alive = await db.reviewRun.findMany({
    where: aliveRuns(orgId, now),
    select: { id: true },
  })
  await db.reviewRun.updateMany({
    where: {
      orgId,
      finishedAt: null,
      id: { notIn: alive.map((run) => run.id) },
      // Said so since it was read.
      OR: [
        { aliveAt: null },
        { aliveAt: { lte: new Date(now.getTime() - SILENT_MS) } },
      ],
    },
    data: { error: CUT_OFF, finishedAt: now },
  })
}
