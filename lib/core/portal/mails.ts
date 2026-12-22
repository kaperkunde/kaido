import { sendMail } from "@/lib/core/mail"
import type { PublicApp } from "@/lib/core/portal/apps"
import { sign } from "@/lib/core/portal/shared"
import { absolute, paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import { publicStrings } from "@/lib/strings/public"

const t = publicStrings.mail

const link = (app: PublicApp, token: string) =>
  absolute(paths.portalConfirm(app.org.slug, app.slug, token))

export function mailReportLink(
  db: Db,
  app: PublicApp,
  { reportId, email }: { reportId: string; email: string },
  now: Date,
) {
  return sendMail(db, {
    to: email,
    subject: t.confirmSubject(app.name),
    heading: t.confirmHeading,
    paragraphs: [t.confirmBody, t.ignore],
    cta: {
      text: t.confirmCta,
      url: link(app, sign("confirm", { r: reportId, e: email }, now)),
    },
    reason: t.reason,
  })
}

export function mailFollowLink(
  db: Db,
  app: PublicApp,
  issue: { id: string; number: number },
  email: string,
  now: Date,
) {
  return sendMail(db, {
    to: email,
    subject: t.followSubject(app.name, issue.number),
    heading: t.followHeading,
    paragraphs: [t.followBody, t.ignore],
    cta: {
      text: t.followCta,
      url: link(app, sign("confirm", { i: issue.id, e: email }, now)),
    },
    reason: t.reason,
  })
}
