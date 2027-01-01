import { absolute, paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"

import { environmentAt } from "./choose"
import { fixerIdOf } from "./fixer"
import type { Of } from "./run-key"

/**
 * Whether the sessions of a provider reach Kaido. Nothing says so up front: the
 * network of a cloud environment is set at the provider, and what it blocks
 * never gets here. So it is told by what sessions do. One that ends its turn
 * without having got its key missed it. After two in a row, the next ones get a
 * task that needs no calls, and the settings say what to allow. Once a day a
 * session is given a code again, to see whether it works by then.
 */

/** Each environment has a network of its own. Null: the provider's default. */
export type Place = { fixerId: string; environment: string | null }

/** One can have forgotten it, or have waited too long. */
const MISSES = 2
const AGAIN_MS = 24 * 60 * 60_000

const keyOf = ({ fixerId, environment }: Place) => ({
  fixerId,
  environment: environment ?? "",
})

/** False: a session there is to do without calls to Kaido. */
export async function mayReach(
  db: Db,
  place: Place,
  now: Date,
): Promise<boolean> {
  const row = await db.sessionReach.findUnique({
    where: { fixerId_environment: keyOf(place) },
  })
  return !row || row.missed.length < MISSES || row.triesAt <= now
}

const run = {
  select: {
    fixerId: true,
    repo: { select: { fixerEnvironmentId: true, fixerEnvironments: true } },
  },
} as const

/** The key's row and where its session runs. */
async function keyAt(db: Db, where: Of | { id: string }) {
  const row = await db.askKey.findFirst({
    where,
    select: { id: true, keyHash: true, fixRun: run, pullRun: run },
  })
  const of = row?.fixRun ?? row?.pullRun
  if (!row || !of) return null
  const fixerId = fixerIdOf(of)
  const environment = environmentAt(of.repo, fixerId)
  return { id: row.id, got: row.keyHash !== null, at: { fixerId, environment } }
}

/** For a session that is sent on. One that got its key before can again. */
export async function mayReachAgain(
  db: Db,
  of: Of,
  now: Date,
): Promise<boolean> {
  const key = await keyAt(db, of)
  return !key || key.got || mayReach(db, key.at, now)
}

/** A session got its key: what was noted of its place is over. */
export async function noteReached(db: Db, keyId: string): Promise<void> {
  const key = await keyAt(db, { id: keyId })
  if (key) await db.sessionReach.deleteMany({ where: keyOf(key.at) })
}

/** A session's turn ended by itself. Each session counts once. */
export async function noteTurnEnd(db: Db, of: Of, now: Date): Promise<void> {
  const key = await keyAt(db, of)
  if (!key || key.got) return
  const where = { fixerId_environment: keyOf(key.at) }
  const before = await db.sessionReach.findUnique({ where })
  if (before?.missed.includes(key.id)) return
  const data = {
    missed: [...(before?.missed ?? []), key.id].slice(-MISSES),
    triesAt: new Date(now.getTime() + AGAIN_MS),
  }
  await db.sessionReach.upsert({
    where,
    create: { ...keyOf(key.at), ...data },
    update: data,
  })
}

/** An admin says that it is allowed now: the next session tries. */
export const tryReach = (db: Db, fixerId: string, now: Date) =>
  db.sessionReach.updateMany({ where: { fixerId }, data: { triesAt: now } })

export type CutOff = {
  /** Null: the provider's default. */
  environment: string | null
  /** What its network has to allow, with POST. */
  host: string
  /** From then on a session tries again. Null: the next one does. */
  triesAt: Date | null
}

/** By provider: the environments in use whose sessions do not reach Kaido. */
export async function cutOffs(
  db: Db,
  now: Date,
): Promise<Map<string, CutOff[]>> {
  const found = new Map<string, CutOff[]>()
  const rows = (
    await db.sessionReach.findMany({ orderBy: { environment: "asc" } })
  ).filter((row) => row.missed.length >= MISSES)
  if (rows.length === 0) return found
  const repos = await db.repo.findMany({
    where: { fixingEnabled: true },
    select: { fixerEnvironmentId: true, fixerEnvironments: true },
  })
  const { host } = new URL(absolute(paths.apiKey()))
  for (const { fixerId, environment, triesAt } of rows) {
    const used = repos.some(
      (repo) => (environmentAt(repo, fixerId) ?? "") === environment,
    )
    if (!used) continue
    const one = {
      environment: environment || null,
      host,
      triesAt: triesAt > now ? triesAt : null,
    }
    found.set(fixerId, [...(found.get(fixerId) ?? []), one])
  }
  return found
}
