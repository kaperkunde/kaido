"use server"

import { cookies, headers } from "next/headers"
import { redirect } from "next/navigation"

import { paths } from "@/lib/core/urls"
import { getAuth } from "@/lib/server/auth"
import { endReporterSession } from "@/lib/server/reporter"
import {
  canAccessOrg,
  listOrgs,
  ORG_COOKIE,
  requireAdmin,
} from "@/lib/server/session"

/** The shell's own actions: not admin actions, so not in the registry. */

export async function switchOrganization(formData: FormData): Promise<void> {
  const admin = await requireAdmin()
  const slug = String(formData.get("slug") ?? "")
  const org = (await listOrgs()).find((row) => row.slug === slug)
  if (org && canAccessOrg(admin, org.id)) {
    ;(await cookies()).set(ORG_COOKIE, org.slug, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
    })
  }
  redirect(paths.overview())
}

export async function signOut(): Promise<void> {
  await getAuth().api.signOut({ headers: await headers() })
  // One "Sign out" leaves nobody signed in on this browser.
  await endReporterSession()
  redirect(paths.signIn())
}
