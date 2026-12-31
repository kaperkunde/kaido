import type { MailMessage } from "@/lib/core/contracts/seams"
import { sendMail } from "@/lib/core/mail"
import { BACKOFF_MINUTES, LEASE_MS } from "@/lib/core/notify/send"
import { absolute, paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import type { Prisma } from "@/lib/generated/prisma/client"
import { ADMIN_MAIL, DAILY_MAIL, EVENTS } from "@/lib/strings/admin-mail"

import { dailySummary } from "./daily"
import { DAILY, isAdminEvent } from "./events"
import { confidentialPulls, issueLine, linkIn, NAMED } from "./line"

/**
 * Sends what is due in the admins' outbox. What happened in the same minute
 * goes to an admin in one mail, so that a hundred imported issues are not a
 * hundred mails.
 */

const BATCH = 500
const SHOWN = 25
/** No event is looked for that far back, so none is told again. */
const KEPT_MS = 90 * 24 * 60 * 60_000

const INCLUDE = {
  user: { select: { email: true } },
  org: { select: { slug: true, name: true } },
  issue: { select: NAMED },
} satisfies Prisma.AdminMailInclude

type Row = Prisma.AdminMailGetPayload<{ include: typeof INCLUDE }>

/** Its title is not that of a confidential issue's pull request any more. */
const withoutTitle = (row: Row, kept: ReadonlyMap<string, string>): Row => ({
  ...row,
  title: kept.get(row.path ?? "") ?? row.title,
})

const about = (row: Row) =>
  row.issue
    ? issueLine(row.issue, row.detail)
    : `${row.title ?? ""}${row.detail ? ` (${row.detail})` : ""}`

const linkOf = (row: Row, severalOrgs: boolean): string => {
  const path = row.issue
    ? paths.issue(row.issue.number)
    : (row.path ?? paths.overview())
  return linkIn(severalOrgs && row.org ? row.org.slug : null, path)
}

const footer = () => ({
  links: [
    {
      label: ADMIN_MAIL.change,
      url: absolute(paths.settings("notifications")),
    },
  ],
})

function eventMail(
  to: string,
  rows: Row[],
  severalOrgs: boolean,
): MailMessage | null {
  const told = rows.flatMap((row) =>
    isAdminEvent(row.event) ? [{ row, event: EVENTS[row.event] }] : [],
  )
  const [first] = told
  if (!first) return null
  const org = (row: Row) => (severalOrgs && row.org ? `${row.org.name}: ` : "")
  if (told.length === 1) {
    return {
      to,
      subject: `${first.event.subject}: ${about(first.row)}`.slice(0, 200),
      heading: first.event.subject,
      paragraphs: [`${org(first.row)}${about(first.row)}`],
      cta: { text: ADMIN_MAIL.open, url: linkOf(first.row, severalOrgs) },
      reason: ADMIN_MAIL.reason,
      ...footer(),
    }
  }
  return {
    to,
    subject: ADMIN_MAIL.several(told.length),
    heading: ADMIN_MAIL.several(told.length),
    paragraphs: [],
    preheader: `${first.event.subject}: ${about(first.row)}`,
    sections: [
      {
        rows: told.slice(0, SHOWN).map(({ row, event }) => ({
          text: about(row),
          detail: `${org(row)}${event.subject}`,
          url: linkOf(row, severalOrgs),
        })),
      },
      ...(told.length > SHOWN
        ? [
            {
              rows: [
                {
                  text: DAILY_MAIL.more(told.length - SHOWN),
                  url: absolute(paths.overview()),
                },
              ],
            },
          ]
        : []),
    ],
    cta: { text: ADMIN_MAIL.openKaido, url: absolute(paths.overview()) },
    reason: ADMIN_MAIL.reason,
    ...footer(),
  }
}

async function dailyMail(
  db: Db,
  { userId, user }: Row,
  now: Date,
): Promise<MailMessage | null> {
  const summary = await dailySummary(db, userId, now)
  return (
    summary && {
      to: user.email,
      heading: DAILY_MAIL.heading,
      ...summary,
      cta: { text: ADMIN_MAIL.openKaido, url: absolute(paths.overview()) },
      reason: DAILY_MAIL.reason,
      ...footer(),
    }
  )
}

async function settle(db: Db, rows: Row[], error: string | null, now: Date) {
  const attempts = new Set(rows.map((row) => row.attempts))
  for (const before of attempts) {
    const wait = BACKOFF_MINUTES[before]
    await db.adminMail.updateMany({
      where: {
        id: {
          in: rows.flatMap((row) => (row.attempts === before ? [row.id] : [])),
        },
      },
      data: {
        attempts: before + 1,
        lastError: error,
        ...(error === null
          ? { status: "sent", sentAt: now }
          : wait === undefined
            ? { status: "failed" }
            : { nextAttemptAt: new Date(now.getTime() + wait * 60_000) }),
      },
    })
  }
}

export async function sendAdminMail(
  db: Db,
  now: Date,
): Promise<{ sent: number; failed: number }> {
  await db.adminMail.deleteMany({
    where: { createdAt: { lt: new Date(now.getTime() - KEPT_MS) } },
  })
  const found = await db.adminMail.findMany({
    where: { status: "pending", nextAttemptAt: { lte: now } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: BATCH,
    include: INCLUDE,
  })
  const count = { sent: 0, failed: 0 }
  if (found.length === 0) return count
  const kept = await confidentialPulls(db, [
    ...new Set(found.flatMap(({ path, orgId }) => (path && orgId) ?? [])),
  ])
  const due = found.map((row) => withoutTitle(row, kept))
  const severalOrgs = (await db.organization.count()) > 1
  const mails = Map.groupBy(due, (row) =>
    row.event === DAILY ? row.id : row.userId,
  )
  for (const rows of mails.values()) {
    // Claimed, so an overlapping pass leaves it alone.
    const claimed = await db.adminMail.updateMany({
      where: {
        id: { in: rows.map((row) => row.id) },
        status: "pending",
        nextAttemptAt: { lte: now },
      },
      data: { nextAttemptAt: new Date(now.getTime() + LEASE_MS) },
    })
    if (claimed.count === 0) continue
    const [first] = rows
    let error: string | null = null
    try {
      const mail =
        first!.event === DAILY
          ? await dailyMail(db, first!, now)
          : eventMail(first!.user.email, rows, severalOrgs)
      const result = mail ? await sendMail(db, mail) : null
      if (result && !result.ok) error = result.code
      else if (result) count.sent++
    } catch (thrown) {
      // Only the class: a message may hold an address.
      error = thrown instanceof Error ? thrown.name : "error"
    }
    if (error) count.failed++
    await settle(db, rows, error, now)
  }
  return count
}
