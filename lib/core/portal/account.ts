import { randomUUID } from "node:crypto"

import { ok, type Result } from "@kaperkunde/next-kit"

import { LIVE } from "@/lib/core/apps/live"
import { oneLine } from "@/lib/core/fix/claude-sessions"
import { sendMail } from "@/lib/core/mail"
import { resendLink } from "@/lib/core/portal/pending"
import { gone, HOUR, read, sign } from "@/lib/core/portal/shared"
import { ON_PORTAL } from "@/lib/core/portal/status"
import { statusPath } from "@/lib/core/portal/status-link"
import { hashToken, newToken } from "@/lib/core/security/tokens"
import { absolute, paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import type { Prisma } from "@/lib/generated/prisma/client"
import type { CloseReason, IssueStatus } from "@/lib/generated/prisma/enums"
import { publicStrings } from "@/lib/strings/public"

/**
 * A reporter's account is an address they have proven, by a report's link or by
 * a sign-in link, in every app at once.
 * It is never a `User`: each of those is an admin.
 */

export const SESSION_DAYS = 365
const LINK_HOURS = 1
const SESSION_PREFIX = "kd_reporter_"
const LISTED_MAX = 100

/** Only for an address whose owner has just used a link mailed to it. */
export async function startSession(
  db: Db,
  { email, linkId }: { email: string; linkId?: string },
  now: Date = new Date(),
): Promise<{ token: string } | null> {
  // A used link's row stays until the link itself is over.
  await db.reporterSession.deleteMany({
    where: { expiresAt: { lt: new Date(now.getTime() - LINK_HOURS * HOUR) } },
  })
  const { token, hash } = newToken(SESSION_PREFIX)
  const { count } = await db.reporterSession.createMany({
    data: {
      tokenHash: hash,
      email,
      linkId,
      createdAt: now,
      expiresAt: new Date(now.getTime() + SESSION_DAYS * 24 * HOUR),
    },
    skipDuplicates: true,
  })
  return count === 1 ? { token } : null
}

export async function sessionEmail(
  db: Db,
  token: string,
  now: Date = new Date(),
): Promise<string | null> {
  const session = await db.reporterSession.findUnique({
    where: { tokenHash: hashToken(token) },
  })
  return session && session.expiresAt > now ? session.email : null
}

/**
 * Whether a link may sign this browser in as `email`. Somebody else's session
 * is replaced only where its owner was shown that and agreed (`replaces`):
 * the link may be a stranger's, who wants their reports.
 */
export function maySignIn(
  email: string,
  current: string | null,
  replaces: string,
): boolean {
  return current === null || current === email || current === replaces
}

export async function endSession(
  db: Db,
  token: string,
  now: Date = new Date(),
): Promise<void> {
  await db.reporterSession.updateMany({
    where: { tokenHash: hashToken(token), expiresAt: { gt: now } },
    data: { expiresAt: now },
  })
}

/**
 * Mails a sign-in link to a reporter's address. Says nothing about whether
 * there is one. Callers limit how often, and answer first: the time it takes
 * would say it. An admin gets a link of their own. The address need not be
 * confirmed yet: using the link proves it.
 */
export async function mailSignIn(
  db: Db,
  address: string,
  now: Date = new Date(),
): Promise<void> {
  const email = address.trim().toLowerCase()
  const admin = await db.user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
  })
  if (admin) return
  const reporter = await db.reporter.findFirst({
    where: {
      externalId: `email:${email}`,
      blockedAt: null,
    },
  })
  if (!reporter) return
  const t = publicStrings.mail
  await sendMail(db, {
    to: email,
    subject: t.signInSubject,
    heading: t.signInHeading,
    paragraphs: [t.signInBody, t.ignore],
    cta: {
      text: t.signInCta,
      url: absolute(
        paths.signInLink(
          sign("sign-in", { e: email, n: randomUUID() }, now, LINK_HOURS),
        ),
      ),
    },
    reason: t.signInReason,
  })
}

/** Reads only: mail scanners open links, so opening one signs nobody in. */
export function previewSignIn(
  token: string,
  now: Date = new Date(),
): { email: string } | null {
  const value = read("sign-in", token, now)
  return value ? { email: value.e } : null
}

/** Works once. */
export async function redeemSignIn(
  db: Db,
  token: string,
  now: Date = new Date(),
): Promise<Result<{ token: string }>> {
  const value = read("sign-in", token, now)
  if (!value) return gone()
  const session = await startSession(
    db,
    { email: value.e, linkId: value.n },
    now,
  )
  return session ? ok(session) : gone()
}

export type MyIssue = {
  id: string
  number: number
  app: string
  /** The reviewed title, or the start of their own words until there is one. */
  title: string
  status: IssueStatus
  closeReason: CloseReason | null
  createdAt: Date
  path: string
}

/**
 * What the address filed, newest first. Only reports its owner stood behind:
 * anybody can type an address, and an app can name one through the API.
 */
export async function listMyIssues(db: Db, email: string): Promise<MyIssue[]> {
  const mine: Prisma.ReportWhereInput = {
    kind: "report",
    trust: "verified_email",
    channel: { in: ["portal", "admin"] },
    reporter: { externalId: `email:${email}` },
  }
  const issues = await db.issue.findMany({
    where: {
      ...ON_PORTAL,
      app: { ...LIVE, portalEnabled: true },
      reports: { some: mine },
    },
    orderBy: { createdAt: "desc" },
    take: LISTED_MAX,
    include: {
      app: { include: { org: { select: { slug: true } } } },
      reports: { where: mine, orderBy: { createdAt: "asc" }, take: 1 },
    },
  })
  return issues.map((issue) => ({
    id: issue.id,
    number: issue.number,
    app: issue.app.name,
    title: issue.title || oneLine(issue.reports[0]?.text ?? "", 120),
    status: issue.status,
    closeReason: issue.closeReason,
    createdAt: issue.createdAt,
    path: statusPath(issue.app, issue),
  }))
}

export type UnconfirmedReport = {
  id: string
  app: string
  /** The start of its text, by which its owner knows it. */
  text: string
  /** Null while the report is held until it is confirmed. */
  issue: {
    number: number
    status: IssueStatus
    closeReason: CloseReason | null
    path: string
  } | null
}

/** Sent on the portal with this address, whoever typed it. */
const unconfirmedOf = (email: string): Prisma.ReportWhereInput => ({
  kind: "report",
  channel: "portal",
  trust: "unverified_email",
  confirmedAt: null,
  reporter: { externalId: `email:${email}` },
  app: { ...LIVE, portalEnabled: true },
  OR: [{ issueId: null }, { issue: ON_PORTAL }],
})

/**
 * Reports with the address that nobody has confirmed, newest first. Signing in
 * proves the address, not that its owner wrote them: they stay unverified until
 * their own link is used.
 */
export async function listUnconfirmed(
  db: Db,
  email: string,
): Promise<UnconfirmedReport[]> {
  const reports = await db.report.findMany({
    where: unconfirmedOf(email),
    orderBy: { createdAt: "desc" },
    take: LISTED_MAX,
    include: {
      app: { include: { org: { select: { slug: true } } } },
      issue: true,
    },
  })
  return reports.map(({ id, app, issue, text }) => ({
    id,
    app: app.name,
    text: oneLine(text, 120),
    issue: issue && {
      number: issue.number,
      status: issue.status,
      closeReason: issue.closeReason,
      path: statusPath(app, issue),
    },
  }))
}

/**
 * Mails the link that confirms one of those reports, also long after the first
 * one ran out. Never confirms it here: a session lasts too long to vouch for a
 * text, which may start a fix.
 */
export async function mailUnconfirmed(
  db: Db,
  { email, reportId }: { email: string; reportId: string },
  now: Date = new Date(),
): Promise<Result> {
  const report = await db.report.findFirst({
    where: { ...unconfirmedOf(email), id: reportId },
    include: {
      app: { include: { org: { select: { slug: true, name: true } } } },
    },
  })
  if (!report) return gone()
  const pending = sign("pending", { r: report.id, e: email }, now)
  return resendLink(db, report.app, pending, now)
}
