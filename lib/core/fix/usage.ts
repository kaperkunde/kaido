import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Fixer, FixerUsage } from "@/lib/core/contracts/fixer"
import type { Db } from "@/lib/db"
import type { FixerConnection } from "@/lib/generated/prisma/client"
import type { FixerChoice } from "@/lib/generated/prisma/enums"
import { LIMIT } from "@/lib/strings/fix"

import { SETTINGS_ID } from "./findings"
import { fixerById, fixerName, fixerOfRow, fixerRows, INSTALL } from "./fixer"
import type { Limit } from "./limit"
import { wakeRepo } from "./queue"
import { NOT_WAITING } from "./states"

/**
 * Each session provider has a pause of its own: it is out of usage, or nearly.
 * A person's pause, on the row "install", holds for all of them. They are
 * stored on the FixerConnection rows, so a restart loses nothing. One for usage
 * ends when the plan says there is usage again; where the fixer
 * cannot tell, one session goes first, to see that it works. Then the others
 * follow one by one.
 */

const MINUTE = 60_000
/**
 * From this much of a shared limit on, in percent, no session starts any more:
 * what is left is for the ones at work, so that they can finish. In an admin's
 * own order each provider has a maximum of its own instead (`stopAt`).
 */
export const STOP_STARTING_AT = 95
const REACHED = 100
/** With no reset time known, and after a try that was refused. */
export const RETRY_MS = 30 * MINUTE
/** Not at the very minute the limit resets. */
export const AFTER_RESET_MS = 2 * MINUTE
/** Between two sessions, while the queue gets going again. */
export const SPREAD_MS = MINUTE
/** A session at work this long is not one that is about to be refused. */
export const PROOF_MS = 3 * MINUTE

export type PauseView = {
  reason: "usage" | "person"
  by: string | null
  since: Date
  /** Paused ahead of the limit, at this much of it. Null: it is reached. */
  percent: number | null
  /** When the usage limit resets. Null: not known. */
  resetsAt: Date | null
  /** When Kaido tries again by itself. */
  triesAt: Date | null
  /** It is being tried now. */
  trying: boolean
  /** The provider it is about. Null: a person paused all. */
  provider: string | null
}

const read = (db: Db, id: string) =>
  db.fixerConnection.findUnique({ where: { id } })

type Pause = Partial<
  Pick<
    FixerConnection,
    | "pausedAt"
    | "pausedBy"
    | "limitedAt"
    | "limitResetsAt"
    | "limitPercent"
    | "limitTriedAt"
    | "nextStartAt"
  >
>

async function write(db: Db, id: string, data: Pause) {
  // One that was disconnected meanwhile stays away.
  if (id !== INSTALL) {
    await db.fixerConnection.updateMany({ where: { id }, data })
    return
  }
  await db.fixerConnection.upsert({
    where: { id },
    create: { id, ...data },
    update: data,
  })
}

/** Whether a person paused all of them. */
export const pausedByPerson = async (db: Db): Promise<boolean> =>
  (await read(db, INSTALL))?.pausedAt != null

export async function fixerChoice(db: Db): Promise<FixerChoice> {
  const settings = await db.installSettings.findUnique({
    where: { id: SETTINGS_ID },
    select: { fixerChoice: true },
  })
  return settings?.fixerChoice ?? "automatic"
}

/** From how much of a shared limit on nothing starts at a provider. */
export const stopAt = (
  row: Pick<FixerConnection, "maxPercent">,
  choice: FixerChoice,
): number => (choice === "order" ? row.maxPercent : STOP_STARTING_AT)

const NO_LIMIT = {
  limitedAt: null,
  limitResetsAt: null,
  limitPercent: null,
  limitTriedAt: null,
}

/** A limit that was met. Null: when it resets is not known. */
export type MetLimit = { resetsAt: Date | null }

type Reached = { percent: number; resetsAt: Date | null }

/** The limits that are at `percent` or over, as one: until all have reset. */
function reached(
  usage: FixerUsage,
  percent: number,
  now: Date,
  { everyLimit = false } = {},
): Reached | null {
  const over = usage.windows.filter(
    (window) =>
      window.usedPercent >= percent &&
      (everyLimit || window.shared) &&
      // Read before it reset.
      (!window.resetsAt || window.resetsAt > now),
  )
  if (over.length === 0) return null
  const times = over.map((window) => window.resetsAt?.getTime() ?? NaN)
  return {
    percent: Math.floor(Math.max(...over.map((window) => window.usedPercent))),
    resetsAt: times.some(Number.isNaN) ? null : new Date(Math.max(...times)),
  }
}

const usageOf = async (fixer: Fixer) => {
  const usage = await fixer.usage()
  return usage.ok ? usage : null
}
const usageNow = async (db: Db, id: string) => usageOf(await fixerById(db, id))

/** Whether it is used for new sessions, by what was last seen of it. */
const takesWork = (row: FixerConnection) =>
  row.checkedAt === null ||
  (row.signedIn && (row.uncapped || row.usage !== null))

/**
 * Why no session starts now, or null: with several providers, as long as one
 * has usage left, there is no pause. Else it is the one that is back first.
 */
export async function pauseView(db: Db, now: Date): Promise<PauseView | null> {
  const person = await read(db, INSTALL)
  if (person?.pausedAt) {
    return {
      reason: "person",
      by: person.pausedBy,
      since: person.pausedAt,
      provider: null,
      percent: null,
      resetsAt: null,
      triesAt: null,
      trying: false,
    }
  }
  const rows = (await fixerRows(db)).filter((row) => row.enabled)
  const able = rows.filter(takesWork)
  const [row] = (able.length > 0 ? able : rows).toSorted(
    (a, b) =>
      Number(a.limitedAt !== null) - Number(b.limitedAt !== null) ||
      Number(a.nextStartAt ?? 0) - Number(b.nextStartAt ?? 0),
  )
  if (!row?.limitedAt) return null
  const trying =
    row.limitTriedAt !== null || !row.nextStartAt || row.nextStartAt <= now
  return {
    reason: "usage",
    by: null,
    since: row.limitedAt,
    percent: row.limitPercent,
    resetsAt: row.limitResetsAt,
    triesAt: trying ? null : row.nextStartAt,
    trying,
    provider: fixerName(row),
  }
}

/** A weekly limit is the longest one: a later time in the words is not one. */
const SAID_MAX_MS = 8 * 24 * 60 * MINUTE

/**
 * Whether a session that seems to have met a limit really did, and when that
 * resets. Its words are its own and its record can be old, so the plan decides
 * where it answers. Null: there is usage left, so nothing is held up.
 */
export async function confirmLimit(
  db: Db,
  id: string,
  limit: Limit | null,
  now: Date,
): Promise<MetLimit | null> {
  if (!limit) return null
  const usage = await usageNow(db, id)
  const said =
    limit.saidReset && limit.saidReset.getTime() - now.getTime() <= SAID_MAX_MS
      ? limit.saidReset
      : null
  if (!usage) return { resetsAt: limit.resetsAt ?? said }
  if (usage.extra) return null
  // The limit of one model may be what stopped it.
  const all = { everyLimit: true }
  const met =
    reached(usage, REACHED, now, all) ??
    reached(usage, STOP_STARTING_AT, now, all)
  if (met) return { resetsAt: limit.resetsAt ?? met.resetsAt ?? said }
  // It stopped before a reset that has passed since: it only has to go on.
  return said && said <= now ? { resetsAt: said } : null
}

/** The service refused a start or a message: it holds, whatever the plan says. */
export async function noteRefusal(
  db: Db,
  id: string,
  limit: Limit,
  now: Date,
): Promise<void> {
  const met = await confirmLimit(db, id, limit, now)
  await noteLimit(db, id, met ?? { resetsAt: null }, now, now)
}

/**
 * The account is out of usage: a session that began at `began` was stopped or
 * refused for it.
 */
export async function noteLimit(
  db: Db,
  id: string,
  limit: MetLimit,
  began: Date | null,
  now: Date,
): Promise<void> {
  const row = await read(db, id)
  const tried = row?.limitTriedAt ?? null
  // It worked before the try that is under way: old news.
  if (row?.limitedAt && tried && began && began < tried) return
  const { resetsAt } = limit
  const ahead = resetsAt !== null && resetsAt > now
  if (row?.limitedAt && !tried && row.limitPercent === null) {
    // Known from another session: only a later reset is news.
    if (!ahead || (row.limitResetsAt && row.limitResetsAt >= resetsAt!)) return
  }
  // Reset since it stopped, for example while Kaido was down: try at once.
  const passed = resetsAt !== null && !ahead && began && began < resetsAt
  await write(db, id, {
    limitedAt: row?.limitedAt ?? now,
    limitResetsAt: ahead ? resetsAt : null,
    limitPercent: null,
    limitTriedAt: null,
    nextStartAt: ahead
      ? new Date(resetsAt!.getTime() + AFTER_RESET_MS)
      : passed
        ? now
        : new Date(now.getTime() + RETRY_MS),
  })
}

/** No session starts until `limit` has reset. */
async function waitFor(
  db: Db,
  id: string,
  row: FixerConnection | null,
  { percent, resetsAt }: Reached,
  now: Date,
) {
  await write(db, id, {
    limitedAt: row?.limitedAt ?? now,
    limitResetsAt: resetsAt,
    // Reached once, it stays so until it resets.
    limitPercent:
      percent >= REACHED || (row?.limitedAt && row.limitPercent === null)
        ? null
        : percent,
    limitTriedAt: null,
    nextStartAt: new Date(
      resetsAt ? resetsAt.getTime() + AFTER_RESET_MS : now.getTime() + RETRY_MS,
    ),
  })
}

/**
 * Whether one provider has room for a session now, by its pause and its plan.
 * Null: it has none, and why is stored. Asked before anything is taken.
 */
export async function roomAt(
  db: Db,
  row: FixerConnection,
  now: Date,
): Promise<{ usage: Awaited<ReturnType<Fixer["usage"]>> } | null> {
  if (row.nextStartAt && row.nextStartAt > now) return null
  const usage = await fixerOfRow(row).usage()
  // A person who says "try now" may use up what is left (`tryAgain`).
  const pressed =
    row.limitedAt && !row.limitResetsAt && row.limitPercent === null
  const choice = await fixerChoice(db)
  const stop = pressed ? REACHED : stopAt(row, choice)
  // A maximum below the limit holds also where the plan goes on for money.
  const goesOn =
    usage.ok && usage.extra && (choice === "automatic" || stop >= REACHED)
  const limit = usage.ok && !goesOn && reached(usage, stop, now)
  if (!limit) return { usage }
  await waitFor(db, row.id, row, limit, now)
  return null
}

/**
 * Takes the place there is. "turn": this was the one turn there is, so the
 * caller uses it or gives it back (`giveTurnBack`).
 */
export async function takeRoom(
  db: Db,
  row: FixerConnection,
  knowsUsage: boolean,
  now: Date,
): Promise<"yes" | "turn" | "no"> {
  if (!row.limitedAt && !row.nextStartAt) return "yes"
  // Only one of several passes gets it.
  const { count } = await db.fixerConnection.updateMany({
    where: { id: row.id, pausedAt: null, nextStartAt: row.nextStartAt },
    data:
      row.limitedAt && !knowsUsage
        ? {
            limitTriedAt: now,
            limitResetsAt: null,
            nextStartAt: new Date(now.getTime() + RETRY_MS),
          }
        : { ...NO_LIMIT, nextStartAt: new Date(now.getTime() + SPREAD_MS) },
  })
  return count > 0 ? "turn" : "no"
}

/** Whether a session that is on this provider may go on now. */
export async function mayGoOn(
  db: Db,
  id: string,
  now: Date,
): Promise<"yes" | "turn" | "no"> {
  if (await pausedByPerson(db)) return "no"
  const row = await read(db, id)
  // Nothing stored of it, or gone: then its session says so.
  if (!row) return id === INSTALL ? firstTime(db, now) : "yes"
  const room = await roomAt(db, row, now)
  return room ? takeRoom(db, row, room.usage.ok, now) : "no"
}

async function firstTime(db: Db, now: Date) {
  const row = (await fixerRows(db)).find(({ id }) => id === INSTALL)
  return !row || (await roomAt(db, row, now)) ? "yes" : "no"
}

/** The turn went by without a session, for another reason. */
export async function giveTurnBack(
  db: Db,
  id: string,
  now: Date,
): Promise<void> {
  await db.fixerConnection.updateMany({
    where: { id, limitTriedAt: now },
    data: {
      limitTriedAt: null,
      nextStartAt: new Date(now.getTime() + SPREAD_MS),
    },
  })
}

/** A session that began at `began` works: if it was the try, the pause ends. */
export async function sessionWorks(
  db: Db,
  id: string,
  began: Date | null,
  now: Date,
): Promise<void> {
  if (!began) return
  await db.fixerConnection.updateMany({
    where: { id, limitTriedAt: { lte: began } },
    data: { ...NO_LIMIT, nextStartAt: now },
  })
}

/** With nothing left to start there is nothing to pause or to spread. */
export async function endIdlePause(db: Db, now: Date): Promise<void> {
  const over = { nextStartAt: { lte: now }, limitTriedAt: null }
  if ((await db.fixerConnection.count({ where: over })) === 0) return
  const waiting = { state: { in: ["queued" as const, "starting" as const] } }
  if (
    (await db.fixRun.count({
      // One that waits for another fix or an issue has nothing to start yet.
      where: { ...waiting, ...NOT_WAITING },
    })) > 0 ||
    (await db.pullRun.count({ where: waiting })) > 0 ||
    (await db.triageSession.count({ where: waiting })) > 0
  ) {
    return
  }
  await db.fixerConnection.updateMany({
    where: over,
    data: { ...NO_LIMIT, nextStartAt: null },
  })
}

/**
 * Tries now, up to the limit itself: a person asked, or it is another account.
 */
export async function tryAgain(db: Db, id: string, now: Date): Promise<void> {
  await db.fixerConnection.updateMany({
    where: { id, limitedAt: { not: null } },
    data: {
      limitTriedAt: null,
      limitResetsAt: null,
      limitPercent: null,
      nextStartAt: now,
    },
  })
}

/**
 * How much may be used has changed: those that are stopped are looked at anew,
 * not only once their limit resets. One that still has no room waits on.
 */
export async function lookAgain(db: Db, now: Date, id?: string) {
  await db.fixerConnection.updateMany({
    where: { id, limitedAt: { not: null }, limitTriedAt: null },
    data: { nextStartAt: now },
  })
}

/**
 * A person pauses the queue, or lets it go on. Sessions at work go on either
 * way. While the usage limit is reached, going on means trying now.
 */
export async function setPause(
  db: Db,
  paused: boolean,
  by: string,
  now: Date,
): Promise<Result<{ pause: PauseView | null }>> {
  const row = await read(db, INSTALL)
  if (paused) {
    if (!row?.pausedAt) {
      await write(db, INSTALL, { pausedAt: now, pausedBy: by })
    }
    return ok({ pause: await pauseView(db, now) })
  }
  if (row?.pausedAt) {
    await write(db, INSTALL, {
      pausedAt: null,
      pausedBy: null,
      ...(row.limitedAt ? {} : { nextStartAt: now }),
    })
  } else {
    const limited = (await fixerRows(db)).filter((one) => one.limitedAt)
    const full: Reached[] = []
    for (const one of limited) {
      const usage = await usageOf(fixerOfRow(one))
      const still = usage && !usage.extra && reached(usage, REACHED, now)
      if (still) {
        full.push(still)
        await waitFor(db, one.id, one, still, now)
      } else await tryAgain(db, one.id, now)
    }
    if (limited.length > 0 && full.length === limited.length) {
      const times = full.flatMap(({ resetsAt }) => resetsAt ?? [])
      const first = times.toSorted((a, b) => +a - +b)[0] ?? null
      return fail("CONFLICT", LIMIT.still(first))
    }
  }
  await wakeAll(db)
  return ok({ pause: await pauseView(db, now) })
}

/** Every repository with a run that has a session to start looks again. */
export async function wakeAll(db: Db): Promise<void> {
  const where = { state: { in: ["queued" as const, "starting" as const] } }
  const query = {
    where,
    distinct: ["repoId" as const],
    select: { repoId: true },
  }
  const rows = [
    ...(await db.fixRun.findMany(query)),
    ...(await db.pullRun.findMany(query)),
    ...(await db.triageSession.findMany(query)),
  ]
  for (const repoId of new Set(rows.map((row) => row.repoId))) {
    await wakeRepo(db, repoId, "goes on")
  }
}
