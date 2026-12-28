import { createHmac } from "node:crypto"

import { checkRateLimit } from "@kaperkunde/security"
import { fail } from "@kaperkunde/next-kit"
import { z } from "zod"

import { lastingKey } from "@/lib/core/security/counters"
import { signToken, verifyToken } from "@/lib/core/security/hmac"
import { networkOf } from "@/lib/core/security/network"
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

/** Addresses are never stored from a visit, only this: one for a whole /64. */
export function hashIp(ip: string): string {
  return createHmac("sha256", env().KAIDO_AUTH_SECRET)
    .update(`ip:${networkOf(ip)}`)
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

/**
 * False once any key has used up its window. All limits share a store that
 * forgets the one unused longest when it is full, but never a key that ends in
 * ":*". So only a small, fixed number of keys may end so.
 */
export function within(
  max: number,
  windowMs: number,
  ...keys: string[]
): boolean {
  return keys
    .map((key) => checkRateLimit(`portal:${key}`, { max, windowMs }).allowed)
    .every(Boolean)
}

/** Well below what the store holds, so the other limits keep their place. */
const MAIL_COUNTERS = 4096

/**
 * One limit for every mail a stranger can have sent to an address, whichever
 * form they use. No traffic may push its counter out, so addresses share a fixed
 * number of them. Two that meet in one can be refused a mail too early, never
 * get one too many.
 */
export function mayMail(email: string): boolean {
  const counter =
    createHmac("sha256", env().KAIDO_AUTH_SECRET)
      .update(`mail:${email}`)
      .digest()
      .readUInt32BE() % MAIL_COUNTERS
  return within(5, HOUR, `mail:${counter}:*`)
}

/**
 * The limit of an admin's sign-in links, which reports filed with their address
 * do not use up. Counted for every address, as it must not tell who is one.
 */
export const mayMailAdmin = (email: string) =>
  within(5, HOUR, lastingKey("admin-link", email))

export const tooMany = () => fail("RATE_LIMITED", t.errors.tooMany)
export const gone = () => fail("NOT_FOUND", t.errors.gone)
