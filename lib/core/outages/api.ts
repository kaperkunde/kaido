import {
  bearerToken,
  clientIpFromHeaders,
  type RateLimit,
} from "@kaperkunde/security"

import {
  hashIp,
  limited,
  problemResponse,
  readBody,
} from "@/lib/core/intake/api"
import type { Db } from "@/lib/db"
import { env } from "@/lib/env"

import { readKuma } from "./kuma"
import { verifyOutageKey } from "./monitors"
import { handleEvent } from "./raise"

/** `POST /api/v1/outages`, without the framework. */

/**
 * Uptime Kuma sends a call once, and all at once when a server goes: a lost
 * one is a missed outage, so there is room for many monitors.
 */
const LIMIT: RateLimit = { max: 1200, windowMs: 60_000 }

export async function handleOutage(
  db: Db,
  request: Request,
  now = new Date(),
): Promise<Response> {
  const ip = hashIp(
    clientIpFromHeaders(request.headers, {
      hops: env().KAIDO_TRUSTED_PROXY_HOPS,
    }),
  )
  const refused = limited(`outages:ip:${ip}`, LIMIT)
  if (refused) return refused
  const key = await verifyOutageKey(
    db,
    bearerToken(request.headers.get("authorization")),
    now,
  )
  if (!key) {
    return problemResponse(
      401,
      "UNAUTHORIZED",
      "Send a valid outage key as a bearer token.",
      { headers: { "www-authenticate": "Bearer" } },
    )
  }
  const raw = await readBody(request)
  if (raw === null) {
    return problemResponse(413, "INVALID", "The request is too large.")
  }
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return problemResponse(400, "INVALID", "The body is not JSON.")
  }
  const event = readKuma(body)
  if (!event) {
    return problemResponse(
      400,
      "INVALID",
      "Send Uptime Kuma's own JSON: heartbeat, monitor and msg.",
    )
  }
  if (event !== "nothing") await handleEvent(db, key, event, now)
  return Response.json({ received: event === "nothing" ? "ok" : event.status })
}
