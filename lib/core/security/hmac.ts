import { createHmac, randomBytes } from "node:crypto"

import { safeEqual } from "@kaperkunde/security"

export { safeEqual }

const hex = (secret: string, data: string) =>
  createHmac("sha256", secret).update(data, "utf8").digest("hex")

/** `sha256=<hex>` over the body alone, as GitHub and Forgejo sign webhooks. */
export function signBody(secret: string, body: string): string {
  return `sha256=${hex(secret, body)}`
}

export function verifyBody(
  secret: string,
  body: string,
  signature: string | null | undefined,
): boolean {
  if (!secret || !signature) return false
  return safeEqual(signature, signBody(secret, body))
}

export const SIGNATURE_HEADER = "x-kaido-signature"
export const TIMESTAMP_HEADER = "x-kaido-timestamp"

/** Kaido's own outgoing webhooks: the signature covers `<seconds>.<body>`. */
export function signWithTimestamp(
  secret: string,
  body: string,
  now: Date = new Date(),
): { timestamp: string; signature: string } {
  const timestamp = String(Math.floor(now.getTime() / 1000))
  return { timestamp, signature: signBody(secret, `${timestamp}.${body}`) }
}

export function verifyWithTimestamp(
  secret: string,
  body: string,
  timestamp: string | null | undefined,
  signature: string | null | undefined,
  {
    now = new Date(),
    toleranceSeconds = 300,
  }: { now?: Date; toleranceSeconds?: number } = {},
): boolean {
  if (!timestamp || !/^\d+$/.test(timestamp)) return false
  const age = Math.abs(now.getTime() / 1000 - Number(timestamp))
  if (age > toleranceSeconds) return false
  return verifyBody(secret, `${timestamp}.${body}`, signature)
}

/** A secret for signing webhooks, shown once or kept sealed. */
export function newSigningSecret(): string {
  return `whsec_${randomBytes(32).toString("base64url")}`
}

/**
 * A signed, expiring token carrying a small JSON value, for links read by
 * people who are not signed in (email confirmation, replies). `purpose` keeps
 * one kind of link from being used as another. It is signed, not encrypted.
 */
export function signToken(
  secret: string,
  purpose: string,
  value: unknown,
  expiresAt: Date,
): string {
  const payload = Buffer.from(
    JSON.stringify({ v: value, e: Math.floor(expiresAt.getTime() / 1000) }),
  ).toString("base64url")
  return `${payload}.${hex(secret, `${purpose}.${payload}`)}`
}

/** The value, or null when the token is forged, for another purpose or old. */
export function verifyToken(
  secret: string,
  purpose: string,
  token: string,
  now: Date = new Date(),
): unknown {
  const [payload, signature, ...rest] = token.split(".")
  if (!secret || !payload || !signature || rest.length > 0) return null
  if (!safeEqual(signature, hex(secret, `${purpose}.${payload}`))) return null
  try {
    const { v, e } = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as { v: unknown; e: number }
    return e * 1000 > now.getTime() ? v : null
  } catch {
    return null
  }
}
