import { connectInstallation, takeState } from "@/lib/core/forge/setup"
import { getDb } from "@/lib/db"

import { back, callbackAdmin, plain } from "../respond"

export const dynamic = "force-dynamic"

/** The App was installed (or an owner was asked to). */
export async function GET(request: Request): Promise<Response> {
  const admin = await callbackAdmin()
  if (admin instanceof Response) return admin
  const query = new URL(request.url).searchParams
  const state = query.get("state")
  if (!state) return plain()
  const row = await takeState(getDb(), state, admin.id)
  if (!row) return plain()
  const installationId = query.get("installation_id")
  if (!installationId) return back(row.returnTo, "requested")
  const result = await connectInstallation(getDb(), row.orgId, installationId)
  return result.ok ? back(row.returnTo, "connected") : plain(result.message)
}
