import { Card, CardContent } from "@kaperkunde/ui/card"
import Link from "next/link"

import { EmptyState } from "@/components/shared/empty-state"
import { listPortalApps } from "@/lib/core/portal/apps"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { publicStrings as t } from "@/lib/strings/public"

export default async function SupportHomePage() {
  const apps = await listPortalApps(getDb())
  if (apps.length === 0) {
    return (
      <EmptyState
        title={t.homeEmpty}
        action={
          <Link
            href={paths.signIn()}
            className="inline-flex min-h-11 items-center underline"
          >
            {t.adminSignIn}
          </Link>
        }
      />
    )
  }
  const severalOrgs = new Set(apps.map((app) => app.orgId)).size > 1
  return (
    <>
      <p className="text-muted-foreground text-center">{t.homeWelcome}</p>
      <ul className="flex flex-col gap-2">
        {apps.map((app) => (
          <li key={app.id}>
            <Link href={paths.portal(app.org.slug, app.slug)}>
              <Card>
                <CardContent className="flex min-h-11 flex-row items-center justify-between gap-3">
                  <span className="min-w-0 break-words">
                    <span className="font-semibold">{app.name}</span>
                    {severalOrgs && (
                      <span className="text-muted-foreground block text-xs">
                        {app.org.name}
                      </span>
                    )}
                  </span>
                  <span aria-hidden className="text-primary">
                    →
                  </span>
                </CardContent>
              </Card>
            </Link>
          </li>
        ))}
      </ul>
    </>
  )
}
