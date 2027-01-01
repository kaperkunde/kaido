import { fail, ok, type Result } from "@kaperkunde/next-kit"
import { z } from "zod"

import type { Db } from "@/lib/db"
import { Prisma, type FixerConnection } from "@/lib/generated/prisma/client"
import { FIXERS } from "@/lib/strings/fixers"

import { fixerById, fixerName, fixerOfRow, fixerRows, INSTALL } from "./fixer"
import { environmentOffers, type EnvironmentOffer } from "./own-environment"
import { cutOffs, type CutOff } from "./session-reach"
import { tryAgain } from "./usage"

/**
 * What was last seen of the fixer's session providers (the FixerConnection
 * rows). The sign-in code passes through here and is kept nowhere.
 */

const STALE_MS = 5 * 60_000

export type FixerState =
  "not_configured" | "unreachable" | "signed_out" | "ready"

export type FixerStatusView = {
  state: FixerState
  detail: string | null
  checkedAt: Date | null
  /** While a sign-in waits for its code. */
  loginUrl: string | null
  loginExpiresAt: Date | null
}

const usageSeen = z.object({
  /** How much of its fullest shared limit is used. */
  percent: z.number(),
  resetsAt: z.string().nullable(),
  /** Its plan goes on for extra money. */
  extra: z.boolean(),
  budget: z.boolean(),
})
export type UsageSeen = z.infer<typeof usageSeen>

export type ProviderView = FixerStatusView & {
  id: string
  name: string
  /** Null: the one from the environment. */
  url: string | null
  /** The one from the environment: it can be turned off, not taken away. */
  install: boolean
  enabled: boolean
  privateRepos: boolean
  uncapped: boolean
  /** In an admin's own order, how much of its limit may be used, in percent. */
  maxPercent: number
  /** Whether an account is signed in there. */
  signsIn: boolean
  /** Null: it does not show how much is left. */
  usage: UsageSeen | null
  /** Out of usage or at its maximum, and when it is tried again. */
  limited: { triesAt: Date | null } | null
  /** Its environments whose sessions do not reach Kaido. */
  cutOff: CutOff[]
  /** One it could make for Kaido, which an admin has to approve. */
  environmentOffer: EnvironmentOffer | null
}

/** The fields a check or a sign-in changes. */
type Seen = Partial<
  Pick<
    FixerConnection,
    | "name"
    | "signsIn"
    | "signedIn"
    | "detail"
    | "checkedAt"
    | "loginUrl"
    | "loginExpiresAt"
  >
> & {
  usage?: UsageSeen
  environments?: { repos: number | null } | typeof Prisma.DbNull
}

export async function saveFixer(
  db: Db,
  id: string,
  data: Seen &
    Partial<
      Pick<
        FixerConnection,
        "enabled" | "privateRepos" | "uncapped" | "maxPercent" | "position"
      >
    >,
): Promise<FixerConnection | null> {
  // Only the one from the environment is there without its row.
  if (id === INSTALL) {
    return db.fixerConnection.upsert({
      where: { id },
      create: { id, ...data },
      update: data,
    })
  }
  await db.fixerConnection.updateMany({ where: { id }, data })
  return db.fixerConnection.findUnique({ where: { id } })
}

/** `unreachable` is a stored row that is signed out with this detail. */
const UNREACHABLE = "The fixer did not answer."

/** What it says of itself now, as it is stored. */
export async function look(
  fixer: ReturnType<typeof fixerOfRow>,
  now: Date,
): Promise<Seen> {
  const [status, usage] = await Promise.all([fixer.status(), fixer.usage()])
  const shared = usage.ok ? usage.windows.filter(({ shared }) => shared) : []
  const [fullest] = shared.toSorted((a, b) => b.usedPercent - a.usedPercent)
  return {
    signedIn: status.ok && status.signedIn,
    detail: status.ok ? (status.detail ?? null) : UNREACHABLE,
    checkedAt: now,
    ...(status.ok
      ? {
          signsIn: status.signsIn ?? true,
          environments: status.environments ?? Prisma.DbNull,
          ...(status.name ? { name: status.name } : {}),
        }
      : {}),
    // One that does not answer this time keeps what it said before.
    ...(usage.ok && fullest
      ? {
          usage: {
            percent: Math.floor(fullest.usedPercent),
            resetsAt: fullest.resetsAt?.toISOString() ?? null,
            extra: usage.extra,
            budget: usage.budget ?? false,
          },
        }
      : {}),
  }
}

/** Whether it answered as a session provider, signed in there or not. */
export const answers = (seen: Seen): boolean => seen.signsIn !== undefined

function viewOf(
  row: FixerConnection,
  cutOff: CutOff[],
  environmentOffer: EnvironmentOffer | null,
  now: Date,
): ProviderView {
  const pending =
    !row.signedIn && row.loginExpiresAt !== null && row.loginExpiresAt > now
  const usage = usageSeen.safeParse(row.usage).data ?? null
  const reset = usage?.resetsAt && new Date(usage.resetsAt) <= now
  return {
    id: row.id,
    name: fixerName(row),
    url: row.url,
    install: row.id === INSTALL,
    enabled: row.enabled,
    privateRepos: row.privateRepos,
    uncapped: row.uncapped,
    maxPercent: row.maxPercent,
    signsIn: row.signsIn,
    state: row.signedIn
      ? "ready"
      : row.detail === UNREACHABLE || row.checkedAt === null
        ? "unreachable"
        : "signed_out",
    detail: row.detail,
    checkedAt: row.checkedAt,
    loginUrl: pending ? row.loginUrl : null,
    loginExpiresAt: pending ? row.loginExpiresAt : null,
    usage: usage && reset ? { ...usage, percent: 0, resetsAt: null } : usage,
    limited: row.limitedAt ? { triesAt: row.nextStartAt } : null,
    cutOff,
    environmentOffer,
  }
}

/**
 * All of them, in their order; asked again when what is stored is older than
 * `maxAgeMs` (0: always).
 */
export async function fixerProviders(
  db: Db,
  now: Date,
  maxAgeMs = STALE_MS,
): Promise<ProviderView[]> {
  const looked = await Promise.all(
    (await fixerRows(db)).map(async (row) => {
      const age = row.checkedAt && now.getTime() - row.checkedAt.getTime()
      if (age !== null && age >= 0 && age < maxAgeMs) return row
      return saveFixer(db, row.id, await look(fixerOfRow(row), now))
    }),
  )
  const rows = looked.filter((row) => row !== null)
  const cut = await cutOffs(db, now)
  const offers = await environmentOffers(db, rows, cut)
  return rows.map((row) =>
    viewOf(row, cut.get(row.id) ?? [], offers.get(row.id) ?? null, now),
  )
}

/** Of all as one: ready as soon as one that is turned on is. */
export function overall(providers: ProviderView[]): FixerStatusView {
  const used = providers.filter((one) => one.enabled)
  const one =
    used.find(({ state }) => state === "ready") ??
    used.find(({ state }) => state === "signed_out") ??
    used[0] ??
    providers[0]
  return {
    state: one?.state ?? "not_configured",
    detail: one?.detail ?? null,
    checkedAt: one?.checkedAt ?? null,
    loginUrl: one?.loginUrl ?? null,
    loginExpiresAt: one?.loginExpiresAt ?? null,
  }
}

export const fixerStatus = async (
  db: Db,
  now: Date,
  maxAgeMs = STALE_MS,
): Promise<FixerStatusView> => overall(await fixerProviders(db, now, maxAgeMs))

/**
 * The provider a sign-in is for. Left out: the one that waits for a code, or
 * else the first one an account signs in at.
 */
async function signInAt(
  db: Db,
  id: string | undefined,
  waiting: boolean,
): Promise<Result<{ id: string }>> {
  const rows = await fixerRows(db)
  if (id !== undefined) {
    return rows.some((row) => row.id === id)
      ? ok({ id })
      : fail("NOT_FOUND", FIXERS.notThere)
  }
  const row =
    (waiting ? rows.find(({ loginUrl }) => loginUrl !== null) : undefined) ??
    rows.find(({ signsIn, signedIn }) => signsIn && !signedIn) ??
    rows.find(({ signsIn }) => signsIn)
  return ok({ id: row?.id ?? INSTALL })
}

export async function startFixerLogin(
  db: Db,
  provider?: string,
): Promise<Result<{ url: string; expiresAt: Date }>> {
  const at = await signInAt(db, provider, false)
  if (!at.ok) return at
  const result = await (await fixerById(db, at.id)).loginStart()
  if (!result.ok) return result
  const { url, expiresAt } = result
  await saveFixer(db, at.id, { loginUrl: url, loginExpiresAt: expiresAt })
  return ok({ url, expiresAt })
}

export async function finishFixerLogin(
  db: Db,
  code: string,
  now: Date,
  provider?: string,
): Promise<Result<{ state: FixerState }>> {
  const at = await signInAt(db, provider, true)
  if (!at.ok) return at
  const result = await (await fixerById(db, at.id)).loginFinish(code)
  if (!result.ok) return fail(result.code, result.message)
  await saveFixer(db, at.id, {
    loginUrl: null,
    loginExpiresAt: null,
    checkedAt: null,
  })
  await tryAgain(db, at.id, now)
  const providers = await fixerProviders(db, now, 0)
  const state = providers.find(({ id }) => id === at.id)?.state
  return ok({ state: state ?? "not_configured" })
}
