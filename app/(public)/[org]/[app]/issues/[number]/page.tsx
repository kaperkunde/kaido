import { FormNote } from "@kaperkunde/ui/form-status"
import type { Metadata } from "next"
import { notFound } from "next/navigation"

import { StatusForms } from "@/components/public/status-forms"
import { StatusView } from "@/components/public/status-view"
import { findApp } from "@/lib/core/portal/apps"
import { publicIssue } from "@/lib/core/portal/status"
import { getDb } from "@/lib/db"
import { canAccessOrg, currentAdmin } from "@/lib/server/session"
import { publicStrings as t } from "@/lib/strings/public"

export const metadata: Metadata = { robots: { index: false, follow: false } }

export default async function StatusPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string; app: string; number: string }>
  searchParams: Promise<{ key?: string; sent?: string; confirmed?: string }>
}) {
  const { org, app: slug, number } = await params
  const { key, sent, confirmed } = await searchParams
  const db = getDb()
  const app = await findApp(db, org, slug)
  if (!app || !/^\d+$/.test(number)) notFound()
  const admin = await currentAdmin()
  // Without the private link: the same answer as for no such issue.
  const issue = await publicIssue(
    db,
    app,
    Number(number),
    admin && canAccessOrg(admin, app.orgId) ? { admin: true } : { key },
  )
  if (!issue) notFound()

  return (
    <>
      <p className="text-muted-foreground text-center">{app.name}</p>
      <FormNote message={confirmed ? t.confirmed : sent ? t.sent : null} />
      <StatusView issue={issue} />
      <StatusForms
        org={org}
        app={slug}
        number={issue.number}
        linkKey={issue.key}
        open={issue.status !== "closed"}
      />
    </>
  )
}
