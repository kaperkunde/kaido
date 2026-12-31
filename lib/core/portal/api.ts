import { statusFor } from "@kaperkunde/next-kit"
import { clientIpFromHeaders } from "@kaperkunde/security"

import {
  hashIp,
  limited,
  LIMITS,
  problemResponse,
  readInput,
  readSendKey,
} from "@/lib/core/intake/api"
import {
  keylessRequestSchema,
  type KeylessResponse,
} from "@/lib/core/intake/schema"
import { findApp } from "@/lib/core/portal/apps"
import { submitReport } from "@/lib/core/portal/submit"
import { networkOf } from "@/lib/core/security/network"
import type { Db } from "@/lib/db"
import { env } from "@/lib/env"

/**
 * `POST /api/v1/apps/{org}/{app}/reports`, without the framework: the portal's
 * form for software that people run themselves, which cannot hold a key.
 */

/** The window of the limit on reports; the one on mails can take longer. */
const RETRY_SECONDS = 600

export async function handleKeylessReport(
  db: Db,
  request: Request,
  { org, app: slug }: { org: string; app: string },
): Promise<Response> {
  const ip = clientIpFromHeaders(request.headers, {
    hops: env().KAIDO_TRUSTED_PROXY_HOPS,
  })
  const byIp = limited(`intake:ip:${hashIp(networkOf(ip))}`, LIMITS.ip)
  if (byIp) return byIp

  // Browsers ask before they send this type to another site, and are refused:
  // no page can have its visitors file reports.
  const type = request.headers.get("content-type")?.split(";")[0]?.trim()
  if (type?.toLowerCase() !== "application/json") {
    return problemResponse(415, "INVALID", "Send application/json.")
  }
  const app = await findApp(db, org, slug)
  if (!app?.portalEnabled || !app.portalKeyless) {
    return problemResponse(
      404,
      "NOT_FOUND",
      "There is no app here that takes reports without a key.",
    )
  }
  const input = await readInput(request, keylessRequestSchema)
  if (input instanceof Response) return input
  const sendKey = readSendKey(request)
  if (sendKey instanceof Response) return sendKey

  const result = await submitReport(db, {
    app,
    text: input.text,
    email: input.email ?? "",
    logs: input.logs,
    honeypot: "",
    ip,
    sendKey,
    keyless: true,
  })
  if (!result.ok) {
    return problemResponse(
      statusFor(result.code),
      result.code,
      result.message,
      {
        field: result.field,
        ...(result.code === "RATE_LIMITED"
          ? { headers: { "retry-after": String(RETRY_SECONDS) } }
          : {}),
      },
    )
  }
  // With an address to confirm, no number: some are held where others are not,
  // and that would tell who is a trusted requester, or blocked.
  // No link to the status page: see "Status pages" in ARCHITECTURE.md.
  const body: KeylessResponse =
    result.kind === "check_email"
      ? {
          outcome: "confirm_email",
          issue: null,
          mailed: result.mailed,
        }
      : {
          outcome: "received",
          issue: result.kind === "sent" ? (result.issue?.number ?? null) : null,
        }
  return Response.json(body, { status: 201 })
}
