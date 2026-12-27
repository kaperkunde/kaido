import { Card, CardContent } from "@kaperkunde/ui/card"
import { FormNote } from "@kaperkunde/ui/form-status"
import { notFound } from "next/navigation"

import { Nudge } from "@/components/public/nudge"
import { ReportForm } from "@/components/public/report-form"
import { TermsSentence } from "@/components/public/terms-sentence"
import { getBranding } from "@/lib/core/branding/read"
import { findApp, formRules } from "@/lib/core/portal/apps"
import { legalLinks } from "@/lib/core/portal/legal"
import { replyContext } from "@/lib/core/portal/reply"
import { getDb } from "@/lib/db"
import { signedInEmail } from "@/lib/server/reporter"
import { publicStrings as t } from "@/lib/strings/public"

export default async function PortalPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string; app: string }>
  searchParams: Promise<{ reply?: string; sent?: string; confirmed?: string }>
}) {
  const { org, app: slug } = await params
  const { reply, sent, confirmed } = await searchParams
  const db = getDb()
  const app = await findApp(db, org, slug)
  if (!app) notFound()

  const context = reply ? await replyContext(db, app, reply) : null
  // A mailed reply link and its "thank you" work with the portal off.
  if (!app.portalEnabled && !reply && !sent && !confirmed) {
    notFound()
  }
  const note = sent ? t.sent : confirmed ? t.confirmed : null
  if (!app.portalEnabled && !context) {
    return <FormNote message={note ?? t.replyExpired} />
  }

  const rules = formRules(app)
  const signedInAs = rules.signedInAllowed ? await signedInEmail() : null
  const links = legalLinks(await getBranding(db))
  return (
    <>
      <p className="text-muted-foreground text-center">{app.name}</p>
      <FormNote message={note} />
      {reply && !context && <FormNote message={t.replyExpired} />}
      <Card>
        <CardContent className="flex flex-col gap-3">
          {context ? (
            <>
              <h1>{t.replyTitle(context.issue.number)}</h1>
              <p className="text-muted-foreground">{t.replyIntro}</p>
              <ReportForm org={org} app={slug} reply={reply} />
            </>
          ) : (
            <>
              <h1>{t.portalTitle}</h1>
              <p className="text-muted-foreground">{t.portalIntro}</p>
              <ReportForm
                org={org}
                app={slug}
                askEmail={rules.askEmail}
                emailRequired={rules.emailRequired}
                signedInAs={signedInAs ?? undefined}
              >
                {!signedInAs && rules.askEmail && (
                  <Nudge title={t.confirmNudgeTitle} text={t.confirmNudge} />
                )}
                {!signedInAs &&
                  rules.anonymousAllowed &&
                  (rules.askEmail ? (
                    <Nudge title={t.noEmailTitle} text={t.noEmailNudge} />
                  ) : (
                    <Nudge title={t.anonymousTitle} text={t.anonymousNudge} />
                  ))}
              </ReportForm>
              <TermsSentence terms={links.terms} privacy={links.privacy} />
              {!signedInAs && rules.anonymousAllowed && (
                <p className="text-muted-foreground text-center text-xs">
                  {t.noAccount}
                </p>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </>
  )
}
