import type { Metadata } from "next"

import { AdminShell } from "@/components/shell/admin-shell"
import { waitingForYou } from "@/lib/core/issues/waiting"
import { siteUrl } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { currentOrg, listOrgs, requireAdmin } from "@/lib/server/session"
import packageJson from "@/package.json"

export const metadata: Metadata = { title: "Kaido" }
export const dynamic = "force-dynamic"

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const admin = await requireAdmin()
  const [orgs, org] = await Promise.all([listOrgs(), currentOrg(admin)])
  const waiting = org
    ? await getDb().issue.count({ where: waitingForYou(org.id) })
    : 0

  return (
    <AdminShell
      orgs={orgs.map(({ slug, name }) => ({ slug, name }))}
      org={org ? { slug: org.slug, name: org.name } : null}
      adminName={admin.name}
      waiting={waiting}
      host={new URL(siteUrl()).host}
      version={packageJson.version.split(".").slice(0, 2).join(".")}
    >
      {children}
    </AdminShell>
  )
}
