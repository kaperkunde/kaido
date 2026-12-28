import { createHmac } from "node:crypto"

import { checkRateLimit } from "@kaperkunde/security"
import { fail } from "@kaperkunde/next-kit"
import { z } from "zod"

import { lastingKey } from "@/lib/core/security/counters"
import { signToken, verifyToken } from "@/lib/core/security/hmac"
import { env } from "@/lib/env"
import { publicStrings as t } from "@/lib/strings/public"

/** Signed links, rate limits and the small checks every public form makes. */

export const HOUR = 60 * 60 * 1000
export const CONFIRM_HOURS = 48
export const REPLY_DAYS = 30
export const MAX_TEXT = 10_000

export type LinkPurpose = "confirm" | "pending" | "reply" | "sign-in"

const SHAPES = {
  confirm: z.union([
    z.object({ r: z.string(), e: z.string() }),
    z.object({ i: z.string(), e: z.string() }),
  ]),
  pending: z.object({ r: z.string(), e: z.string() }),
  reply: z.object({ i: z.string(), w: z.string() }),
  "sign-in": z.object({ e: z.string(), n: z.string() }),
}

export function sign<P extends LinkPurpose>(
  purpose: P,
  value: z.output<(typeof SHAPES)[P]>,
  now: Date,
  hours = CONFIRM_HOURS,
): string {
  return signToken(
    env().KAIDO_AUTH_SECRET,
    `portal-${purpose}`,
    value,
    new Date(now.getTime() + hours * HOUR),
  )
}

export function read<P extends LinkPurpose>(
  purpose: P,
  token: string,
  now: Date,
): z.output<(typeof SHAPES)[P]> | null {
  const value = verifyToken(
    env().KAIDO_AUTH_SECRET,
    `portal-${purpose}`,
    token,
    now,
  )
  const parsed = SHAPES[purpose].safeParse(value)
  return parsed.success ? (parsed.data as z.output<(typeof SHAPES)[P]>) : null
}

/** Addresses are never stored from a visit, only this. */
export function hashIp(ip: string): string {
  return createHmac("sha256", env().KAIDO_AUTH_SECRET)
    .update(`ip:${ip}`)
    .digest("hex")
    .slice(0, 32)
}

/** Lower case, or null when it is not an address. */
export function cleanEmail(value: string): string | null {
  const email = value.trim().toLowerCase()
  return email.length <= 254 && z.email().safeParse(email).success
    ? email
    : null
}

/** False once any key has used up its window. */
export function within(
  max: number,
  windowMs: number,
  ...keys: string[]
): boolean {
  return keys
    .map((key) => checkRateLimit(`portal:${key}`, { max, windowMs }).allowed)
    .every(Boolean)
}

/**
 * One limit for every mail a stranger can have sent to an address, whichever
 * form they use.
 */
export const mayMail = (email: string) => within(5, HOUR, `mail:${email}`)

/**
 * The limit of an admin's sign-in links, which reports filed with their address
 * do not use up. Counted for every address, as it must not tell who is one.
 */
export const mayMailAdmin = (email: string) =>
  within(5, HOUR, lastingKey("admin-link", email))

export const tooMany = () => fail("RATE_LIMITED", t.errors.tooMany)
export const gone = () => fail("NOT_FOUND", t.errors.gone)
