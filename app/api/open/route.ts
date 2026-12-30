import { cookies } from "next/headers"

import { absolute, paths, siteUrl } from "@/lib/core/urls"
import {
  canAccessOrg,
  currentAdmin,
  listOrgs,
  ORG_COOKIE,
} from "@/lib/server/session"

export const dynamic = "force-dynamic"

/** A link in a mail: that page, in the organization it is about. */
export async function GET(request: Request): Promise<Response> {
  const admin = await currentAdmin()
  if (!admin) return Response.redirect(absolute(paths.signIn()), 303)
  const query = new URL(request.url).searchParams
  const slug = query.get("org")
  const org = (await listOrgs()).find((row) => row.slug === slug)
  if (org && canAccessOrg(admin, org.id)) {
    ;(await cookies()).set(ORG_COOKIE, org.slug, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
    })
  }
  // Only a page of Kaido, whatever the link says.
  const to = URL.parse(query.get("to") ?? "", `${siteUrl()}/`)
  const own = to?.origin === new URL(siteUrl()).origin
  return Response.redirect(own ? to.href : absolute(paths.overview()), 303)
}
