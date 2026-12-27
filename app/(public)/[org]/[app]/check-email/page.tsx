import { Card, CardContent } from "@kaperkunde/ui/card"
import { FormNote } from "@kaperkunde/ui/form-status"
import { cookies } from "next/headers"
import Link from "next/link"
import { notFound } from "next/navigation"

import { CheckEmailForms } from "@/components/public/check-email-forms"
import { findApp, formRules } from "@/lib/core/portal/apps"
import { pendingReport } from "@/lib/core/portal/pending"
import { statusPath } from "@/lib/core/portal/status-link"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { publicStrings as t } from "@/lib/strings/public"

export default async function CheckEmailPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string; app: string }>
  searchParams: Promise<{ mail?: string }>
}) {
  const { org, app: slug } = await params
  const { mail } = await searchParams
  const db = getDb()
  const app = await findApp(db, org, slug)
  if (!app) notFound()
  const cookie = (await cookies()).get("kaido_pending")?.value
  const pending = cookie ? await pendingReport(db, app, cookie) : null

  return (
    <Card>
      <CardContent className="flex flex-col gap-3 text-center">
        <p aria-hidden className="text-3xl">
          ✉
        </p>
        <h1>{t.checkTitle}</h1>
        {pending ? (
          <>
            <p className="break-words">
              {t.checkSentTo} <strong>{pending.email}</strong>. {t.checkThen}
            </p>
            <p className="text-muted-foreground">
              {t.checkSaved(pending.issue?.number ?? null)}
            </p>
            {pending.issue &&
              app.portalEnabled &&
              !pending.issue.confidential && (
                <Link
                  href={statusPath(app, pending.issue)}
                  className="inline-flex min-h-11 items-center justify-center underline"
                >
                  {t.seeStatus}
                </Link>
              )}
            <FormNote message={mail === "failed" ? t.mailFailed : null} />
            <CheckEmailForms org={org} app={slug} />
            <p className="text-muted-foreground text-xs">{t.checkSpam}</p>
          </>
        ) : (
          <p>{t.checkNothing}</p>
        )}
        {formRules(app).anonymousAllowed && app.portalEnabled && (
          <Link
            href={paths.portal(org, slug)}
            className="inline-flex min-h-11 items-center justify-center text-sm underline"
          >
            {t.fileAgain}
          </Link>
        )}
      </CardContent>
    </Card>
  )
}
