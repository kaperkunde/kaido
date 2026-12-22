import type { Metadata } from "next"

import { AdminShell } from "@/components/shell/admin-shell"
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
  const issueCount = org
    ? await getDb().issue.count({
        where: { orgId: org.id, status: { not: "closed" } },
      })
    : 0

  return (
    <AdminShell
      orgs={orgs.map(({ slug, name }) => ({ slug, name }))}
      org={org ? { slug: org.slug, name: org.name } : null}
      adminName={admin.name}
      issueCount={issueCount}
      host={new URL(siteUrl()).host}
      version={packageJson.version.split(".").slice(0, 2).join(".")}
    >
      {children}
    </AdminShell>
  )
}
