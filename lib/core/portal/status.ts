import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { PublicApp } from "@/lib/core/portal/apps"
import { mailFollowLink } from "@/lib/core/portal/mails"
import {
  cleanEmail,
  gone,
  hashIp,
  HOUR,
  tooMany,
  within,
} from "@/lib/core/portal/shared"
import type { Db } from "@/lib/db"
import type { CloseReason, IssueStatus } from "@/lib/generated/prisma/enums"
import { publicStrings } from "@/lib/strings/public"

const t = publicStrings.errors

/** All the public may know of an issue. No report text, no reporter. */
export type PublicIssue = {
  number: number
  title: string | null
  summary: string | null
  status: IssueStatus
  closeReason: CloseReason | null
  reportCount: number
  createdAt: Date
  reviewedAt: Date | null
  closedAt: Date | null
  duplicateNumber: number | null
}

async function visibleIssue(db: Db, app: PublicApp, number: number) {
  if (!app.portalEnabled) return null
  if (!Number.isSafeInteger(number) || number < 1 || number > 2_147_483_647) {
    return null
  }
  const issue = await db.issue.findUnique({
    where: { orgId_number: { orgId: app.orgId, number } },
    include: {
      duplicateOf: {
        select: { number: true, appId: true, closeReason: true },
      },
    },
  })
  if (
    !issue ||
    issue.appId !== app.id ||
    issue.appUndecided ||
    issue.mainBranch ||
    issue.outage ||
    issue.closeReason === "spam"
  ) {
    return null
  }
  return issue
}

export async function publicIssue(
  db: Db,
  app: PublicApp,
  number: number,
): Promise<PublicIssue | null> {
  const issue = await visibleIssue(db, app, number)
  if (!issue) return null
  const other = issue.duplicateOf
  return {
    number: issue.number,
    title: issue.title,
    summary: issue.publicSummary,
    status: issue.status,
    closeReason: issue.closeReason,
    reportCount: issue.reportCount,
    createdAt: issue.createdAt,
    reviewedAt: issue.lastReviewedAt,
    closedAt: issue.closedAt,
    duplicateNumber:
      other && other.appId === app.id && other.closeReason !== "spam"
        ? other.number
        : null,
  }
}

/** The answer is the same whether or not the address already follows. */
export async function requestFollow(
  db: Db,
  input: {
    app: PublicApp
    number: number
    email: string
    ip: string
    now?: Date
  },
): Promise<Result> {
  const { app, now = new Date() } = input
  const issue = await visibleIssue(db, app, input.number)
  if (!issue) return gone()
  const email = cleanEmail(input.email)
  if (!email) return fail("INVALID", t.emailBad, { field: "email" })
  if (
    !within(5, HOUR / 6, `follow:ip:${hashIp(input.ip)}`) ||
    !within(5, HOUR, `mail:${email}`)
  ) {
    return tooMany()
  }
  const mail = await mailFollowLink(db, app, issue, email, now)
  return mail.ok ? ok() : mail
}

/** A +1: a watcher without a report, once per visitor's address. */
export async function plusOne(
  db: Db,
  input: { app: PublicApp; number: number; ip: string; now?: Date },
): Promise<Result<{ counted: boolean }>> {
  const { app, now = new Date() } = input
  const issue = await visibleIssue(db, app, input.number)
  if (!issue) return gone()
  if (issue.status === "closed") return fail("CONFLICT", t.closed)
  const ipHash = hashIp(input.ip)
  if (!within(10, HOUR / 6, `plus:ip:${ipHash}`)) return tooMany()

  return db.$transaction(async (tx) => {
    // The id intake gives an anonymous reporter, so a report counts too.
    const externalId = `anon:${ipHash}`
    const reporter = await tx.reporter.upsert({
      where: { appId_externalId: { appId: app.id, externalId } },
      create: {
        appId: app.id,
        externalId,
        trust: "anonymous",
        lastSeenAt: now,
      },
      update: { lastSeenAt: now },
    })
    if (reporter.blockedAt) return ok({ counted: false })
    const { count } = await tx.watcher.createMany({
      data: { issueId: issue.id, reporterId: reporter.id, channel: "none" },
      skipDuplicates: true,
    })
    if (count === 0) return ok({ counted: false })
    await tx.issue.update({
      where: { id: issue.id },
      data: { reportCount: { increment: 1 }, lastReportAt: now },
    })
    return ok({ counted: true })
  })
}
