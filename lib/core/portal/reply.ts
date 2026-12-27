import { ok, type Result } from "@kaperkunde/next-kit"

import { ingestReport } from "@/lib/core/intake/ingest"
import type { PublicApp } from "@/lib/core/portal/apps"
import {
  gone,
  hashIp,
  HOUR,
  read,
  REPLY_DAYS,
  sign,
  tooMany,
  within,
} from "@/lib/core/portal/shared"
import { checkText } from "@/lib/core/portal/submit"
import { absolute, paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"

/** The signed link in a question's mail: the form, bound to one issue. */

/** For the mail that asks. Null when the issue or the reporter is gone. */
export async function portalReplyUrl(
  db: Db,
  { issueId, reporterId }: { issueId: string; reporterId: string },
  now: Date = new Date(),
): Promise<string | null> {
  const issue = await db.issue.findUnique({
    where: { id: issueId },
    include: { app: { include: { org: true } } },
  })
  if (!issue) return null
  const token = sign(
    "reply",
    { i: issueId, w: reporterId },
    now,
    REPLY_DAYS * 24,
  )
  return absolute(paths.portalReply(issue.app.org.slug, issue.app.slug, token))
}

/** Works with the portal off: the link was mailed to this reporter. */
export async function replyContext(
  db: Db,
  app: PublicApp,
  token: string,
  now: Date = new Date(),
) {
  const value = read("reply", token, now)
  if (!value) return null
  const issue = await db.issue.findFirst({
    where: { id: value.i, appId: app.id },
  })
  const reporter = await db.reporter.findFirst({
    where: { id: value.w, appId: app.id },
  })
  return issue && reporter ? { issue, reporter } : null
}

export async function submitReply(
  db: Db,
  input: {
    app: PublicApp
    token: string
    text: string
    ip: string
    now?: Date
  },
): Promise<
  Result<{ issue: { id: string; number: number; confidential: boolean } }>
> {
  const { app, now = new Date() } = input
  const found = await replyContext(db, app, input.token, now)
  if (!found) return gone()
  const checked = checkText(input.text)
  if (!checked.ok) return checked
  const ipHash = hashIp(input.ip)
  const { issue, reporter } = found
  if (
    !within(10, HOUR, `reply:ip:${ipHash}`, `reply:${reporter.id}:${issue.id}`)
  ) {
    return tooMany()
  }
  const ingested = await ingestReport(db, {
    appId: app.id,
    channel: "portal",
    text: checked.text,
    reporter: {
      externalId: reporter.externalId,
      email: reporter.email,
      // The link reached them by that address.
      emailConfirmed: Boolean(reporter.email),
    },
    issueNumber: issue.number,
    ipHash,
    now,
  })
  if (!ingested.ok) return ingested
  return ok({ issue })
}
