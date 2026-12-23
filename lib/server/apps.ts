import "server-only"

import { cache } from "react"

import { getDb } from "@/lib/db"
import { currentOrg, requireAdmin } from "@/lib/server/session"

/** The app with this slug in the current organization, for /apps/[app]. */
export const findApp = cache(async (slug: string) => {
  const org = await currentOrg(await requireAdmin())
  if (!org) return null
  return getDb().app.findUnique({
    where: { orgId_slug: { orgId: org.id, slug } },
    select: { id: true, orgId: true, slug: true, name: true, archivedAt: true },
  })
})
