import { Card, CardContent } from "@kaperkunde/ui/card"
import Link from "next/link"
import { notFound } from "next/navigation"

import { ConfirmForm } from "@/components/public/confirm-form"
import { findApp } from "@/lib/core/portal/apps"
import { previewLink } from "@/lib/core/portal/confirm"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { publicStrings as t } from "@/lib/strings/public"

export default async function ConfirmPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string; app: string }>
  searchParams: Promise<{ token?: string }>
}) {
  const { org, app: slug } = await params
  const { token = "" } = await searchParams
  const db = getDb()
  const app = await findApp(db, org, slug)
  if (!app) notFound()
  const link = await previewLink(db, app, token)

  return (
    <Card>
      <CardContent className="flex flex-col gap-3 text-center">
        <h1>{t.confirmTitle}</h1>
        {link ? (
          <>
            <p>
              {link.kind === "follow"
                ? t.confirmFollow(link.number)
                : t.confirmReport}
            </p>
            <ConfirmForm org={org} app={slug} token={token} />
          </>
        ) : (
          <>
            <p>{t.confirmInvalid}</p>
            {app.portalEnabled && (
              <Link
                href={paths.portal(org, slug)}
                className="inline-flex min-h-11 items-center justify-center underline"
              >
                {t.backToForm}
              </Link>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}
