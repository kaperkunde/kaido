import { publicFetch } from "@kaperkunde/security/net"

import { forgeFor } from "@/lib/core/forge"
import { sendMail } from "@/lib/core/mail"
import { confirmedEmail, keptBack } from "@/lib/core/notify"
import { replyLink } from "@/lib/core/notify/reply-link"
import { statusPath } from "@/lib/core/portal/status-link"
import { secretBox } from "@/lib/core/security/secrets"
import {
  SIGNATURE_HEADER,
  signWithTimestamp,
  TIMESTAMP_HEADER,
} from "@/lib/core/security/hmac"
import { absolute } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import type { Prisma } from "@/lib/generated/prisma/client"
import { MAIL } from "@/lib/strings/review"

/** Sends what is due in the outbox. */

export type SendDeps = {
  fetch: (
    url: string,
    init: { method: "POST"; headers: Record<string, string>; body: string },
  ) => Promise<{ status: number }>
}

const DEPS: SendDeps = { fetch: publicFetch }

/** After the n-th failure, wait this long; then give up. */
export const BACKOFF_MINUTES = [1, 5, 30, 120, 720]
export const LEASE_MS = 5 * 60 * 1000
const BATCH = 50

const include = {
  issue: { include: { app: true, org: true } },
  watcher: { include: { reporter: true } },
} satisfies Prisma.NotificationInclude

type Row = Prisma.NotificationGetPayload<{ include: typeof include }>

type Sent = { ok: true } | { ok: false; error: string; final?: boolean }

const bodyOf = (row: Row) =>
  String((row.payload as { body?: unknown }).body ?? "")

const statusUrl = (row: Row) =>
  row.issue.app.portalEnabled && !row.issue.confidential
    ? absolute(
        statusPath({ slug: row.issue.app.slug, org: row.issue.org }, row.issue),
      )
    : null

async function webhook(
  db: Db,
  row: Row,
  now: Date,
  deps: SendDeps,
): Promise<Sent> {
  const { app } = row.issue
  if (!app.webhookUrl || !app.webhookSecretBox) {
    return { ok: false, error: "no webhook is set up", final: true }
  }
  const event = `issue.${row.kind}`
  let status: number | null = null
  let error: string | null = null
  try {
    const secret = secretBox(`app-webhook:${app.id}`).open(app.webhookSecretBox)
    const body = JSON.stringify({
      id: row.id,
      event,
      issue: {
        number: row.issue.number,
        // Somebody may follow it who only reported another one.
        title: row.issue.confidential ? null : row.issue.title,
        status: row.issue.status,
        url: statusUrl(row),
      },
      reporter: { id: row.watcher.reporter.externalId },
      message: bodyOf(row),
      createdAt: row.createdAt.toISOString(),
    })
    const signed = signWithTimestamp(secret, body, now)
    const response = await deps.fetch(app.webhookUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [TIMESTAMP_HEADER]: signed.timestamp,
        [SIGNATURE_HEADER]: signed.signature,
      },
      body,
    })
    status = response.status
    if (status < 200 || status >= 300) error = `HTTP ${status}`
  } catch (thrown) {
    error = thrown instanceof Error ? thrown.name : "error"
  }
  const delivery = {
    ok: error === null,
    status,
    event,
    error,
    deliveredAt: now,
  }
  await db.webhookDelivery.upsert({
    where: { appId: app.id },
    create: { appId: app.id, ...delivery },
    update: delivery,
  })
  return error === null ? { ok: true } : { ok: false, error }
}

async function email(
  db: Db,
  row: Row,
  now: Date,
  withNumber: boolean,
): Promise<Sent> {
  const to = confirmedEmail(row.watcher.reporter)
  if (!to) return { ok: false, error: "no confirmed address", final: true }
  const { app, org, number } = row.issue
  const status = statusUrl(row)
  const result = await sendMail(db, {
    to,
    subject: withNumber
      ? `${MAIL.subject[row.kind]} (#${number})`
      : MAIL.subject[row.kind],
    heading: withNumber ? MAIL.heading(number, app.name) : app.name,
    paragraphs: [MAIL.subject[row.kind]],
    quote: bodyOf(row).split("\n"),
    cta:
      row.kind === "question" || row.kind === "reply"
        ? {
            text: MAIL.answer,
            url: replyLink(
              org.slug,
              app.slug,
              { issueId: row.issueId, reporterId: row.watcher.reporterId },
              now,
            ),
          }
        : status
          ? { text: MAIL.status, url: status }
          : undefined,
    reason: MAIL.reason(app.name),
  })
  return result.ok ? { ok: true } : { ok: false, error: result.code }
}

/** Where this watcher's news goes: their own forge issue, else the issue's. */
async function forgeTarget(db: Db, row: Row) {
  const own = await db.report.findFirst({
    where: {
      reporterId: row.watcher.reporterId,
      issueId: row.issueId,
      channel: "forge",
      repoId: { not: null },
      forgeRef: { startsWith: "issue:" },
    },
    orderBy: { createdAt: "desc" },
  })
  const number = Number(own?.forgeRef?.slice("issue:".length))
  if (own?.repoId && number > 0) return { repoId: own.repoId, number }
  const { forgeRepoId, forgeNumber } = row.issue
  return forgeRepoId && forgeNumber
    ? { repoId: forgeRepoId, number: forgeNumber }
    : null
}

async function forgeComment(
  db: Db,
  row: Row,
  /** Comments made in this pass: several watchers share one. */
  posted: Set<string>,
): Promise<Sent> {
  // Read again: it may have been made confidential since the row was queued.
  const { confidential } = await db.issue.findUniqueOrThrow({
    where: { id: row.issueId },
    select: { confidential: true },
  })
  if (confidential) {
    return { ok: false, error: "the issue is confidential", final: true }
  }
  const target = await forgeTarget(db, row)
  if (!target) return { ok: false, error: "no forge issue", final: true }
  const key = `${target.repoId}#${target.number}:${row.kind}:${bodyOf(row)}`
  if (posted.has(key)) return { ok: true }
  const adapter = await forgeFor(db, target.repoId)
  if (!adapter.ok) return { ok: false, error: adapter.code }
  const result = await adapter.forge.commentOnIssue(
    adapter.repo,
    target.number,
    bodyOf(row),
  )
  if (!result.ok) return { ok: false, error: result.code }
  posted.add(key)
  return { ok: true }
}

export async function sendDue(
  db: Db,
  now: Date,
  deps: SendDeps = DEPS,
): Promise<{ sent: number; failed: number }> {
  const due = await db.notification.findMany({
    where: { status: "pending", nextAttemptAt: { lte: now } },
    orderBy: { createdAt: "asc" },
    take: BATCH,
    include,
  })
  const posted = new Set<string>()
  const count = { sent: 0, failed: 0 }
  for (const row of due) {
    // Claimed, so an overlapping pass leaves it alone.
    const claimed = await db.notification.updateMany({
      where: {
        id: row.id,
        status: "pending",
        nextAttemptAt: row.nextAttemptAt,
      },
      data: { nextAttemptAt: new Date(now.getTime() + LEASE_MS) },
    })
    if (claimed.count === 0) continue
    let result: Sent
    try {
      // Asked again: it may have been made confidential since it was queued.
      const issue = await db.issue.findUniqueOrThrow({
        where: { id: row.issueId },
        select: { confidential: true },
      })
      const kept = await keptBack(db, row.kind, issue, row.watcher.reporter)
      result =
        kept === "all"
          ? { ok: false, error: "the issue is confidential", final: true }
          : row.channel === "webhook"
            ? await webhook(db, row, now, deps)
            : row.channel === "email"
              ? await email(db, row, now, kept === null)
              : row.channel === "forge"
                ? await forgeComment(db, row, posted)
                : { ok: false, error: "no channel", final: true }
    } catch (error) {
      // Only the class: a message may hold an address or a secret.
      result = {
        ok: false,
        error: error instanceof Error ? error.name : "error",
      }
    }
    if (result.ok) {
      count.sent++
      await db.notification.update({
        where: { id: row.id },
        data: {
          status: "sent",
          sentAt: now,
          attempts: row.attempts + 1,
          lastError: null,
        },
      })
      continue
    }
    count.failed++
    const wait = BACKOFF_MINUTES[row.attempts]
    await db.notification.update({
      where: { id: row.id },
      data: {
        attempts: row.attempts + 1,
        lastError: result.error,
        ...(result.final || wait === undefined
          ? { status: "failed" }
          : { nextAttemptAt: new Date(now.getTime() + wait * 60_000) }),
      },
    })
  }
  return count
}
