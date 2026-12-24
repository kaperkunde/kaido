import { z } from "zod"

import { scrub } from "@/lib/core/fix/scrub"

/** What Uptime Kuma's webhook sends: `{ heartbeat, monitor, msg }`. */

const NAME_MAX = 150
const MESSAGE_MAX = 1000
const ADDRESS_MAX = 300

/** Its own numbers for a heartbeat's status. Others say nothing for sure. */
const STATUS: Record<number, "down" | "up"> = { 0: "down", 1: "up" }

const text = z.string().nullish()

// Loose: versions add fields, and only these matter.
const bodySchema = z.object({
  heartbeat: z
    .object({
      status: z.number(),
      msg: text,
      important: z.union([z.boolean(), z.number()]).nullish(),
    })
    .nullish(),
  monitor: z
    .object({
      id: z.union([z.number(), z.string().min(1).max(100)]),
      name: text,
      type: text,
      url: text,
      hostname: text,
      port: z.union([z.number(), z.string()]).nullish(),
    })
    .nullish(),
  msg: text,
})

export type KumaEvent = {
  status: "down" | "up"
  /** The state changed. False for a reminder that it is still down. */
  changed: boolean
  externalId: string
  name: string
  kind: string
  address: string | null
  message: string
}

/** One line, without what must not be shown: query strings, sign-ins, secrets. */
function clean(value: string | null | undefined, max: number): string {
  const line = (value ?? "")
    .slice(0, max * 2)
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim()
    .replace(/(:\/\/)[^\s/?#@]*@/g, "$1")
    .replace(/(:\/\/[^\s?#"'<>]*)[?#][^\s"'<>]*/g, "$1")
  return scrub(line, { keepEmails: true }).slice(0, max)
}

function addressOf(monitor: {
  type?: string | null
  url?: string | null
  hostname?: string | null
  port?: number | string | null
}): string | null {
  // A push monitor has no address, or its own with a token in it.
  if (monitor.type === "push") return null
  if (monitor.url) {
    try {
      const { protocol, host, pathname } = new URL(monitor.url)
      if (host) {
        const path = pathname === "/" ? "" : pathname
        return clean(`${protocol}//${host}${path}`, ADDRESS_MAX)
      }
    } catch {
      // "https://" is what other types of monitor have here.
    }
  }
  const host = clean(monitor.hostname, ADDRESS_MAX)
  if (!host) return null
  return monitor.port ? `${host}:${clean(String(monitor.port), 10)}` : host
}

/**
 * Null: not Uptime Kuma's body. "nothing": a test, or a message that is about
 * no heartbeat, such as one on a certificate.
 */
export function readKuma(body: unknown): KumaEvent | "nothing" | null {
  const parsed = bodySchema.safeParse(body)
  if (!parsed.success) return null
  const { heartbeat, monitor, msg } = parsed.data
  if (!heartbeat) return typeof msg === "string" ? "nothing" : null
  const status = STATUS[heartbeat.status]
  if (!status) return "nothing"
  if (!monitor) return null
  const externalId = String(monitor.id)
  return {
    status,
    changed: Boolean(heartbeat.important),
    externalId,
    name: clean(monitor.name, NAME_MAX) || `Monitor ${externalId}`,
    kind: clean(monitor.type, 40),
    address: addressOf(monitor),
    message: clean(heartbeat.msg || msg, MESSAGE_MAX),
  }
}
