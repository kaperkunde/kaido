import { finishManifest } from "@/lib/core/forge/setup"
import { getDb } from "@/lib/db"

import { callbackAdmin, plain } from "../respond"

export const dynamic = "force-dynamic"

/** GitHub made the App: keep its credentials and go on to installing it. */
export async function GET(request: Request): Promise<Response> {
  const admin = await callbackAdmin()
  if (admin instanceof Response) return admin
  const query = new URL(request.url).searchParams
  const code = query.get("code")
  const state = query.get("state")
  if (!code || !state) return plain()
  const result = await finishManifest(getDb(), {
    code,
    state,
    userId: admin.id,
  })
  return result.ok ? Response.redirect(result.url, 303) : plain(result.message)
}
