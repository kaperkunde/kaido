import { ok, type Result } from "@kaperkunde/next-kit"

import { confirmReport } from "@/lib/core/intake/ingest"
import type { PublicApp } from "@/lib/core/portal/apps"
import { gone, read } from "@/lib/core/portal/shared"
import type { Db, DbTx } from "@/lib/db"

/**
 * What a confirmation link does, for a report or for following an issue. Using
 * it twice changes nothing.
 */

export type LinkPreview =
  | { kind: "report"; number: number | null; done: boolean; text: string }
  | { kind: "follow"; number: number }

type IssueRef = { id: string; number: number }

/** Reads only: mail scanners open links, so opening one confirms nothing. */
export async function previewLink(
  db: Db,
  app: PublicApp,
  token: string,
  now: Date = new Date(),
): Promise<LinkPreview | null> {
  const value = read("confirm", token, now)
  if (!value) return null
  if ("i" in value) {
    const issue = await db.issue.findFirst({
      where: { id: value.i, appId: app.id },
    })
    return issue ? { kind: "follow", number: issue.number } : null
  }
  const report = await findReport(db, app, value)
  return report
    ? {
        kind: "report",
        number: report.issue?.number ?? null,
        done: Boolean(report.confirmedAt),
        // Anybody can type an address: its owner sees what they vouch for.
        text: report.text,
      }
    : null
}

/** Null once the report has moved to another address. */
async function findReport(
  db: Db,
  app: PublicApp,
  { r, e }: { r: string; e: string },
) {
  const report = await db.report.findFirst({
    where: { id: r, appId: app.id },
    include: { issue: { select: { id: true, number: true } }, reporter: true },
  })
  if (!report) return null
  // Not the reporter's `email`: an app can set that through the API.
  return report.reporter.externalId === `email:${e}` ? report : null
}

/** The address is proven: the reporter is verified and watches by email. */
async function verifyReporter(
  tx: DbTx,
  reporter: { id: string; trust: string; emailVerifiedAt: Date | null },
  email: string,
  now: Date,
) {
  await tx.reporter.update({
    where: { id: reporter.id },
    data: {
      email,
      emailVerifiedAt: reporter.emailVerifiedAt ?? now,
      ...(reporter.trust === "forge_account"
        ? {}
        : { trust: "verified_email" }),
    },
  })
}

async function watchByEmail(tx: DbTx, issueId: string, reporterId: string) {
  await tx.watcher.createMany({
    data: { issueId, reporterId, channel: "email" },
    skipDuplicates: true,
  })
  // A webhook or forge watcher keeps its channel.
  await tx.watcher.updateMany({
    where: { issueId, reporterId, channel: "none" },
    data: { channel: "email" },
  })
}

export async function redeemLink(
  db: Db,
  app: PublicApp,
  token: string,
  now: Date = new Date(),
): Promise<Result<{ issue: IssueRef | null }>> {
  const value = read("confirm", token, now)
  if (!value) return gone()
  return "i" in value
    ? follow(db, app, value, now)
    : confirm(db, app, value, now)
}

async function confirm(
  db: Db,
  app: PublicApp,
  value: { r: string; e: string },
  now: Date,
): Promise<Result<{ issue: IssueRef | null }>> {
  const report = await findReport(db, app, value)
  if (!report) return gone()
  if (report.confirmedAt) return ok({ issue: report.issue })

  let issue: IssueRef | null = report.issue
  if (!issue) {
    // Held: only now does it reach an issue.
    const released = await confirmReport(db, { reportId: report.id, now })
    if (!released.ok) return released
    issue = released.issue ?? null
  }

  await db.$transaction(async (tx) => {
    await tx.report.update({
      where: { id: report.id },
      data: {
        trust: "verified_email",
        pendingEmail: false,
        confirmedAt: now,
      },
    })
    await verifyReporter(tx, report.reporter, value.e, now)
    if (issue) await watchByEmail(tx, issue.id, report.reporterId)
  })
  return ok({ issue })
}

async function follow(
  db: Db,
  app: PublicApp,
  value: { i: string; e: string },
  now: Date,
): Promise<Result<{ issue: IssueRef | null }>> {
  const issue = await db.issue.findFirst({
    where: { id: value.i, appId: app.id },
  })
  if (!issue) return gone()
  await db.$transaction(async (tx) => {
    const externalId = `email:${value.e}`
    const reporter = await tx.reporter.upsert({
      where: { appId_externalId: { appId: app.id, externalId } },
      create: {
        appId: app.id,
        externalId,
        email: value.e,
        emailVerifiedAt: now,
        trust: "verified_email",
        lastSeenAt: now,
      },
      update: { lastSeenAt: now },
    })
    if (reporter.blockedAt) return
    await verifyReporter(tx, reporter, value.e, now)
    await watchByEmail(tx, issue.id, reporter.id)
  })
  return ok({ issue })
}
