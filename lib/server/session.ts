import "server-only"

import { cookies, headers } from "next/headers"
import { redirect } from "next/navigation"
import { cache } from "react"

import type { ActionAdmin } from "@/lib/core/contracts/action"
import { needsSetup } from "@/lib/core/setup"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { getAuth } from "@/lib/server/auth"

/** Who is signed in and which organization they look at. */

export const ORG_COOKIE = "kaido_org"

export const currentAdmin = cache(async (): Promise<ActionAdmin | null> => {
  const session = await getAuth().api.getSession({ headers: await headers() })
  if (!session) return null
  const { id, email, name } = session.user
  return { id, email, name }
})

/** For pages: the admin, or off to sign-in (or setup on a new install). */
export async function requireAdmin(): Promise<ActionAdmin> {
  const admin = await currentAdmin()
  if (admin) return admin
  redirect((await needsSetup(getDb())) ? paths.setup() : paths.signIn())
}

/**
 * The one access check. Every admin sees every organization (PLAN Q4); roles
 * would be decided here.
 */
export function canAccessOrg(_admin: ActionAdmin, _orgId: string): boolean {
  return true
}

export const listOrgs = cache(async () =>
  getDb().organization.findMany({
    orderBy: { createdAt: "asc" },
    select: { id: true, slug: true, name: true },
  }),
)

/** The organization chosen in the switcher, else the first; null when none. */
export async function currentOrg(admin: ActionAdmin) {
  const chosen = (await cookies()).get(ORG_COOKIE)?.value
  const orgs = (await listOrgs()).filter((org) => canAccessOrg(admin, org.id))
  return orgs.find((org) => org.slug === chosen) ?? orgs[0] ?? null
}
