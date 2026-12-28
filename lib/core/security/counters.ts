import { createHmac } from "node:crypto"

import { env } from "@/lib/env"

/** Small beside the 10,000 the store of the limits holds: it keeps all of them. */
const COUNTERS = 1024

/**
 * The key of a limit that other traffic must not reset. The store forgets the
 * counter unused longest when it is full, but never one that ends in ":*". So
 * values share a fixed number of them: two that meet in one can be refused too
 * early, never get more tries. Which ones meet cannot be known from outside.
 */
export function lastingKey(what: string, value: string): string {
  const counter =
    createHmac("sha256", env().KAIDO_AUTH_SECRET)
      .update(`${what}:${value}`)
      .digest()
      .readUInt32BE() % COUNTERS
  return `${what}:${counter}:*`
}
