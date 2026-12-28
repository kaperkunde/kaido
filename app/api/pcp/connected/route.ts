import { finishPcp } from "@/lib/core/pcp/connection"
import { absolute, paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { currentAdmin } from "@/lib/server/session"

export const dynamic = "force-dynamic"

/** PCP sends the admin back here, with their yes or no. */
export async function GET(request: Request): Promise<Response> {
  const admin = await currentAdmin()
  if (!admin) return Response.redirect(absolute(paths.signIn()), 303)
  const query = new URL(request.url).searchParams
  const result = await finishPcp(
    getDb(),
    {
      state: query.get("state") ?? "",
      code: query.get("code"),
      iss: query.get("iss"),
      admin,
    },
    new Date(),
  )
  const back = new URL(absolute(paths.settings("pcp")))
  back.searchParams.set(
    "pcp",
    !result.ok ? "failed" : result.declined ? "declined" : "connected",
  )
  return Response.redirect(back, 303)
}
