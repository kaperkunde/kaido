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
  | {
      kind: "report"
      email: string
      number: number | null
      /** Else using it signs in. */
      done: boolean
      text: string
    }
  | { kind: "follow"; email: string; number: number }

type IssueRef = { id: string; number: number; confidential: boolean }

type Redeemed = {
  issue: IssueRef | null
  /**
   * The address to sign in, the first time a report's link is used only: later
   * the link may be in other hands.
   */
  signIn: string | null
}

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
      where: { id: value.i, appId: app.id, confidential: false },
    })
    return issue
      ? { kind: "follow", email: value.e, number: issue.number }
      : null
  }
  const report = await findReport(db, app, value)
  return report
    ? {
        kind: "report",
        email: value.e,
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
    include: {
      issue: { select: { id: true, number: true, confidential: true } },
      reporter: true,
    },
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
): Promise<Result<Redeemed>> {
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
): Promise<Result<Redeemed>> {
  const report = await findReport(db, app, value)
  if (!report) return gone()
  if (report.confirmedAt) return ok({ issue: report.issue, signIn: null })

  let issue: IssueRef | null = report.issue
  // Two may use the link at once: only the one that claims it is signed in.
  let released = false
  if (!issue) {
    // Held: only now does it reach an issue.
    const result = await confirmReport(db, { reportId: report.id, now })
    if (!result.ok) return result
    issue = result.issue ?? null
    if (result.outcome === "already_received") {
      return ok({ issue, signIn: null })
    }
    released = true
  }

  const claimed = await db.$transaction(async (tx) => {
    const { count } = await tx.report.updateMany({
      where: { id: report.id, ...(released ? {} : { confirmedAt: null }) },
      data: {
        trust: "verified_email",
        pendingEmail: false,
        confirmedAt: now,
      },
    })
    if (count === 0) return false
    await verifyReporter(tx, report.reporter, value.e, now)
    if (issue) await watchByEmail(tx, issue.id, report.reporterId)
    return true
  })
  return ok({ issue, signIn: claimed ? value.e : null })
}

async function follow(
  db: Db,
  app: PublicApp,
  value: { i: string; e: string },
  now: Date,
): Promise<Result<Redeemed>> {
  // Made confidential since the link was mailed: nobody else follows it.
  const issue = await db.issue.findFirst({
    where: { id: value.i, appId: app.id, confidential: false },
  })
  if (!issue) return gone()
  await followByEmail(db, issue, value.e, now)
  return ok({ issue, signIn: null })
}

/**
 * Makes an address a watcher. Only for one whose owner used its link, or that
 * an admin gives: from then on Kaido mails it.
 */
export async function followByEmail(
  db: Db,
  issue: { id: string; appId: string },
  email: string,
  now: Date,
): Promise<"added" | "already" | "blocked"> {
  return db.$transaction(async (tx) => {
    const { appId } = issue
    const externalId = `email:${email}`
    const reporter = await tx.reporter.upsert({
      where: { appId_externalId: { appId, externalId } },
      create: {
        appId,
        externalId,
        email,
        emailVerifiedAt: now,
        trust: "verified_email",
        lastSeenAt: now,
      },
      update: { lastSeenAt: now },
    })
    if (reporter.blockedAt) return "blocked"
    const before = await tx.watcher.findUnique({
      where: {
        issueId_reporterId: { issueId: issue.id, reporterId: reporter.id },
      },
    })
    await verifyReporter(tx, reporter, email, now)
    await watchByEmail(tx, issue.id, reporter.id)
    return before && before.channel !== "none" ? "already" : "added"
  })
}
