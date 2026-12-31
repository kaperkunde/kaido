import { Card, CardContent } from "@kaperkunde/ui/card"
import Link from "next/link"
import { notFound } from "next/navigation"

import { ConfirmForm } from "@/components/public/confirm-form"
import { findApp } from "@/lib/core/portal/apps"
import { previewLink } from "@/lib/core/portal/confirm"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { currentReporter } from "@/lib/server/reporter"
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
  const signsIn = link?.kind === "report" && !link.done
  const current = signsIn ? (await currentReporter())?.email : undefined
  const other = current !== link?.email ? current : undefined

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
            <p className="break-words">
              {t.confirmAddress} <strong>{link.email}</strong>
            </p>
            {link.kind === "report" && (
              <div className="border-border flex flex-col gap-1 border-y py-3 text-left">
                <p className="text-muted-foreground text-sm">
                  {t.confirmCheck}
                </p>
                <p className="max-h-80 overflow-y-auto wrap-anywhere whitespace-pre-wrap">
                  {link.text}
                </p>
              </div>
            )}
            {signsIn && !other && <p>{t.confirmSignsIn}</p>}
            <ConfirmForm
              org={org}
              app={slug}
              token={token}
              signedInAs={other}
            />
          </>
        ) : (
          <>
            <p>{t.confirmInvalid}</p>
            <Link
              href={paths.signIn()}
              className="inline-flex min-h-11 items-center justify-center underline"
            >
              {t.confirmLater}
            </Link>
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
