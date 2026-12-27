import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { PublicApp } from "@/lib/core/portal/apps"
import { mailReportLink } from "@/lib/core/portal/mails"
import {
  cleanEmail,
  gone,
  HOUR,
  read,
  sign,
  tooMany,
  within,
} from "@/lib/core/portal/shared"
import type { Db } from "@/lib/db"
import { publicStrings } from "@/lib/strings/public"

/** The check-email page: a report that still waits for its link. */

export async function pendingReport(
  db: Db,
  app: PublicApp,
  pending: string,
  now: Date = new Date(),
) {
  const value = read("pending", pending, now)
  if (!value) return null
  const report = await db.report.findFirst({
    where: { id: value.r, appId: app.id },
    include: {
      issue: { select: { id: true, number: true, confidential: true } },
      reporter: true,
    },
  })
  if (!report || report.reporter.externalId !== `email:${value.e}`) return null
  return { report, email: value.e, issue: report.issue }
}

export async function resendLink(
  db: Db,
  app: PublicApp,
  pending: string,
  now: Date = new Date(),
): Promise<Result> {
  const found = await pendingReport(db, app, pending, now)
  if (!found || found.report.confirmedAt) return gone()
  const { report, email } = found
  if (
    !within(3, HOUR, `resend:${report.id}`) ||
    !within(5, HOUR, `mail:${email}`)
  ) {
    return tooMany()
  }
  const mail = await mailReportLink(
    db,
    app,
    { reportId: report.id, email },
    now,
  )
  return mail.ok ? ok() : mail
}

/** Moves the waiting report to another address and mails that one. */
export async function changeAddress(
  db: Db,
  app: PublicApp,
  pending: string,
  address: string,
  now: Date = new Date(),
): Promise<Result<{ pending: string; mailed: boolean }>> {
  const found = await pendingReport(db, app, pending, now)
  if (!found || found.report.confirmedAt) return gone()
  const email = cleanEmail(address)
  if (!email) {
    return fail("INVALID", publicStrings.errors.emailBad, { field: "email" })
  }
  const { report } = found
  if (
    !within(3, HOUR, `change:${report.id}`) ||
    !within(5, HOUR, `mail:${email}`)
  ) {
    return tooMany()
  }

  if (email !== found.email) {
    await db.$transaction(async (tx) => {
      const externalId = `email:${email}`
      const reporter = await tx.reporter.upsert({
        where: { appId_externalId: { appId: app.id, externalId } },
        create: {
          appId: app.id,
          externalId,
          email,
          trust: "unverified_email",
          reportCount: 1,
          lastSeenAt: now,
        },
        update: { reportCount: { increment: 1 }, lastSeenAt: now },
      })
      await tx.reporter.update({
        where: { id: report.reporterId },
        data: { reportCount: { decrement: 1 } },
      })
      await tx.report.update({
        where: { id: report.id },
        data: { reporterId: reporter.id },
      })
      if (!report.issueId) return
      const others = await tx.report.count({
        where: { issueId: report.issueId, reporterId: report.reporterId },
      })
      if (others === 0) {
        await tx.watcher.deleteMany({
          where: {
            issueId: report.issueId,
            reporterId: report.reporterId,
            channel: "none",
          },
        })
      }
      await tx.watcher.createMany({
        data: {
          issueId: report.issueId,
          reporterId: reporter.id,
          channel: "none",
        },
        skipDuplicates: true,
      })
    })
  }

  const mail = await mailReportLink(
    db,
    app,
    { reportId: report.id, email },
    now,
  )
  return ok({
    pending: sign("pending", { r: report.id, e: email }, now),
    mailed: mail.ok,
  })
}
