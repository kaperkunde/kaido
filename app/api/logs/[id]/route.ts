import { problemResponse } from "@/lib/core/intake/api"
import { findLog, logResponse } from "@/lib/core/intake/logs"
import { getDb } from "@/lib/db"
import { LOGS } from "@/lib/strings/logs"
import { currentAdmin, currentOrg } from "@/lib/server/session"

export const dynamic = "force-dynamic"

/** A log file that came with a report, for a signed-in admin. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const admin = await currentAdmin()
  if (!admin) return problemResponse(401, "UNAUTHORIZED", "Sign in again.")
  const org = await currentOrg(admin)
  const log = org && (await findLog(getDb(), org.id, (await params).id))
  if (!log) {
    return problemResponse(404, "NOT_FOUND", LOGS.none)
  }
  const download = new URL(request.url).searchParams.has("download")
  return logResponse(log, { download })
}
