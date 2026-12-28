import type { Metadata } from "next"

import { AdminShell } from "@/components/shell/admin-shell"
import { ASKS_PERMISSION } from "@/lib/core/fix/permission"
import { waitingForYou } from "@/lib/core/issues/waiting"
import { NEEDS_PERSON } from "@/lib/core/pcp/calls"
import { listOpenPulls } from "@/lib/core/pulls/list"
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
  const [issues, stopped, calls, pulls] = org
    ? await Promise.all([
        getDb().issue.count({ where: waitingForYou(org.id) }),
        // Their cards are on top of the same list.
        getDb().fixRun.count({ where: { orgId: org.id, ...ASKS_PERMISSION } }),
        getDb().toolCall.count({
          where: { orgId: org.id, ...NEEDS_PERSON },
        }),
        listOpenPulls(getDb(), org.id, { limit: 0 }).then(
          ({ needYou }) => needYou,
        ),
      ])
    : [0, 0, 0, 0]

  return (
    <AdminShell
      orgs={orgs.map(({ slug, name }) => ({ slug, name }))}
      org={org ? { slug: org.slug, name: org.name } : null}
      adminName={admin.name}
      waiting={{ issues: issues + stopped + calls, pulls }}
      host={new URL(siteUrl()).host}
      version={packageJson.version.split(".").slice(0, 2).join(".")}
    >
      {children}
    </AdminShell>
  )
}
