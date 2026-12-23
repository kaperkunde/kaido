import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Db } from "@/lib/db"

import { fixerConfigured, getFixer } from "./fixer"
import { tryAgain } from "./usage"

/**
 * What was last seen of the fixer's account (the one FixerConnection row).
 * The sign-in code passes through here and is kept nowhere.
 */

const ID = "install"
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

async function save(
  db: Db,
  data: {
    signedIn?: boolean
    detail?: string | null
    checkedAt?: Date | null
    loginUrl?: string | null
    loginExpiresAt?: Date | null
  },
) {
  return db.fixerConnection.upsert({
    where: { id: ID },
    create: { id: ID, ...data },
    update: data,
  })
}

/** `unreachable` is a stored row that is signed out with this detail. */
const UNREACHABLE = "The fixer did not answer."

/**
 * The status, asked again when what is stored is older than `maxAgeMs`
 * (0: always).
 */
export async function fixerStatus(
  db: Db,
  now: Date,
  maxAgeMs = STALE_MS,
): Promise<FixerStatusView> {
  if (!fixerConfigured()) {
    return {
      state: "not_configured",
      detail: null,
      checkedAt: null,
      loginUrl: null,
      loginExpiresAt: null,
    }
  }
  let row = await db.fixerConnection.findUnique({ where: { id: ID } })
  const age = row?.checkedAt ? now.getTime() - row.checkedAt.getTime() : null
  if (!row || age === null || age < 0 || age >= maxAgeMs) {
    const result = await getFixer().status()
    row = await save(db, {
      signedIn: result.ok && result.signedIn,
      detail: result.ok ? (result.detail ?? null) : UNREACHABLE,
      checkedAt: now,
    })
  }
  const pending =
    !row.signedIn && row.loginExpiresAt !== null && row.loginExpiresAt > now
  return {
    state: row.signedIn
      ? "ready"
      : row.detail === UNREACHABLE
        ? "unreachable"
        : "signed_out",
    detail: row.detail,
    checkedAt: row.checkedAt,
    loginUrl: pending ? row.loginUrl : null,
    loginExpiresAt: pending ? row.loginExpiresAt : null,
  }
}

export async function startFixerLogin(
  db: Db,
): Promise<Result<{ url: string; expiresAt: Date }>> {
  const result = await getFixer().loginStart()
  if (!result.ok) return result
  await save(db, {
    loginUrl: result.url,
    loginExpiresAt: result.expiresAt,
  })
  return ok({ url: result.url, expiresAt: result.expiresAt })
}

export async function finishFixerLogin(
  db: Db,
  code: string,
  now: Date,
): Promise<Result<{ state: FixerState }>> {
  const result = await getFixer().loginFinish(code)
  if (!result.ok) return fail(result.code, result.message)
  await save(db, { loginUrl: null, loginExpiresAt: null, checkedAt: null })
  await tryAgain(db, now)
  const status = await fixerStatus(db, now, 0)
  return ok({ state: status.state })
}
