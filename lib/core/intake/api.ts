import { createHmac } from "node:crypto"

import { statusFor } from "@kaperkunde/next-kit"
import {
  bearerToken,
  checkRateLimit,
  clientIpFromHeaders,
  type RateLimit,
} from "@kaperkunde/security"
import type { z } from "zod"

import { verifyApiKey } from "@/lib/core/apps/keys"
import type { Db } from "@/lib/db"
import { env } from "@/lib/env"
import type { Report } from "@/lib/generated/prisma/client"

import { ingestReport } from "./ingest"
import {
  MAX_SEND_KEY_CHARS,
  reportRequestSchema,
  SEND_KEY_HEADER,
  type Problem,
  type ReportResponse,
} from "./schema"

/** `POST /api/v1/reports`, without the framework. */

const MINUTE = 60_000
export const LIMITS = {
  ip: { max: 120, windowMs: MINUTE },
  key: { max: 60, windowMs: MINUTE },
  reporter: { max: 20, windowMs: MINUTE },
} satisfies Record<string, RateLimit>

export const MAX_BODY_BYTES = 64 * 1024
/** With log files, which JSON makes longer: a quote or a line end takes two. */
export const MAX_REPORT_BYTES = 3 * 1024 * 1024

/** Only this is kept of an address: enough to group reports, not to read it. */
export function hashIp(ip: string): string {
  return createHmac("sha256", env().KAIDO_SECRET_KEY)
    .update(`ip:${ip}`)
    .digest("hex")
    .slice(0, 32)
}

const TITLES: Record<number, string> = {
  400: "Bad request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not found",
  409: "Conflict",
  413: "Content too large",
  415: "Unsupported media type",
  429: "Too many requests",
  500: "Internal server error",
}

export function problemResponse(
  status: number,
  code: string,
  detail: string,
  { field, headers }: { field?: string; headers?: HeadersInit } = {},
): Response {
  const body: Problem = {
    type: "about:blank",
    title: TITLES[status] ?? "Error",
    status,
    detail,
    code,
    ...(field ? { field } : {}),
  }
  const all = new Headers(headers)
  all.set("content-type", "application/problem+json")
  return new Response(JSON.stringify(body), { status, headers: all })
}

/** Null when the request is within the limit. */
export function limited(key: string, limit: RateLimit): Response | null {
  const result = checkRateLimit(key, limit)
  if (result.allowed) return null
  const seconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000))
  return problemResponse(
    429,
    "RATE_LIMITED",
    `Too many requests. Try again in ${seconds} s.`,
    { headers: { "retry-after": String(seconds) } },
  )
}

/** The body as text, or null when it is longer than the limit. */
export async function readBody(
  request: Request,
  max = MAX_BODY_BYTES,
): Promise<string | null> {
  if (Number(request.headers.get("content-length")) > max) {
    return null
  }
  if (!request.body) return ""
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = request.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString("utf8")
}

/** A report's body as the schema has it, or the answer that says what is wrong. */
export async function readInput<T>(
  request: Request,
  schema: z.ZodType<T>,
): Promise<T | Response> {
  const raw = await readBody(request, MAX_REPORT_BYTES)
  if (raw === null) {
    return problemResponse(413, "INVALID", "The request is too large.")
  }
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return problemResponse(400, "INVALID", "The body is not JSON.")
  }
  const parsed = schema.safeParse(body)
  if (parsed.success) return parsed.data
  const [issue] = parsed.error.issues
  return problemResponse(400, "INVALID", issue?.message ?? "Not valid.", {
    field: issue?.path.map(String).join(".") || undefined,
  })
}

/** Null without the header; an answer when it is not usable. */
export function readSendKey(request: Request): string | null | Response {
  const sendKey = request.headers.get(SEND_KEY_HEADER)
  return sendKey !== null && (!sendKey || sendKey.length > MAX_SEND_KEY_CHARS)
    ? problemResponse(
        400,
        "INVALID",
        `${SEND_KEY_HEADER} takes 1 to ${MAX_SEND_KEY_CHARS} characters.`,
      )
    : sendKey
}

/** What a report was answered with the first time it was sent. */
function firstOutcome(report: Report): ReportResponse["outcome"] {
  if (report.kind === "reply") return "reply"
  if (report.mergeKind === "auto_merged") return "merged"
  return report.mergeKind === "maybe" ? "maybe_duplicate" : "new"
}

export async function handleReport(
  db: Db,
  request: Request,
): Promise<Response> {
  const ipHash = hashIp(
    clientIpFromHeaders(request.headers, {
      hops: env().KAIDO_TRUSTED_PROXY_HOPS,
    }),
  )
  const byIp = limited(`intake:ip:${ipHash}`, LIMITS.ip)
  if (byIp) return byIp

  const found = await verifyApiKey(
    db,
    bearerToken(request.headers.get("authorization")),
  )
  if (!found) {
    return problemResponse(
      401,
      "UNAUTHORIZED",
      "Send a valid API key as a bearer token.",
      { headers: { "www-authenticate": "Bearer" } },
    )
  }
  const byKey = limited(`intake:key:${found.key.id}`, LIMITS.key)
  if (byKey) return byKey

  const input = await readInput(request, reportRequestSchema)
  if (input instanceof Response) return input
  const sendKey = readSendKey(request)
  if (sendKey instanceof Response) return sendKey
  const byReporter = limited(
    `intake:reporter:${found.app.id}:${input.reporter}`,
    LIMITS.reporter,
  )
  if (byReporter) return byReporter

  const result = await ingestReport(db, {
    appId: found.app.id,
    channel: "api",
    text: input.text,
    reporter: {
      externalId: input.reporter,
      email: input.email,
      emailTrusted: input.emailTrusted,
    },
    vouchedKeyId:
      input.reporterTrusted && found.key.trustedAt ? found.key.id : undefined,
    issueNumber: input.issueId,
    metadata: input.metadata,
    logs: input.logs,
    ipHash,
    sendKey,
  })
  if (!result.ok) {
    return problemResponse(
      statusFor(result.code),
      result.code,
      result.message,
      { field: result.field },
    )
  }
  return Response.json(
    {
      id: result.report.id,
      issue: result.issue!.number,
      outcome:
        result.outcome === "already_received"
          ? firstOutcome(result.report)
          : result.outcome,
      ...(input.reporterTrusted
        ? { trusted: result.report.vouchedKeyId !== null }
        : {}),
      ...(input.logs?.length
        ? {
            logs: await db.reportLog.count({
              where: { reportId: result.report.id },
            }),
          }
        : {}),
    },
    { status: 201 },
  )
}
