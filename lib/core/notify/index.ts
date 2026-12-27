import { ok, type Result } from "@kaperkunde/next-kit"

import type { NotifyInput } from "@/lib/core/contracts/seams"
import type { Db } from "@/lib/db"
import type {
  Issue,
  NotificationKind,
  Reporter,
} from "@/lib/generated/prisma/client"

/** The address mail may go to: confirmed ones only. */
export function confirmedEmail(
  reporter: Pick<Reporter, "email" | "emailVerifiedAt" | "trust">,
): string | null {
  return reporter.emailVerifiedAt || reporter.trust === "verified_email"
    ? reporter.email
    : null
}

/** Whether a reporter is an admin of this install, by a confirmed address. */
async function isAdmin(
  db: Db,
  reporter: Parameters<typeof confirmedEmail>[0],
): Promise<boolean> {
  const email = confirmedEmail(reporter)
  if (!email) return false
  const alike = await db.user.findMany({
    where: { email: { equals: email, mode: "insensitive" } },
    select: { email: true },
  })
  // The database reads "_" and "%" in an address as any character.
  return alike.some((user) => user.email.toLowerCase() === email.toLowerCase())
}

/**
 * What a watcher of a confidential issue is not told. Its number is in the pull
 * request's title, so news of a fix points at the open change: only admins hear
 * that one is worked on, and only they get the number with "fixed".
 */
export async function keptBack(
  db: Db,
  kind: NotificationKind,
  issue: Pick<Issue, "confidential">,
  reporter: Parameters<typeof confirmedEmail>[0],
): Promise<"all" | "number" | null> {
  if (!issue.confidential) return null
  if (kind !== "fix_started" && kind !== "fixed") return null
  if (await isAdmin(db, reporter)) return null
  return kind === "fix_started" ? "all" : "number"
}

/** Puts one row in the outbox for each watcher who can be told. */
export async function notifyWatchers(
  db: Db,
  input: NotifyInput,
): Promise<Result<{ queued: number }>> {
  const watchers = await db.watcher.findMany({
    where: {
      issueId: input.issueId,
      channel: { not: "none" },
      ...(input.reporterIds ? { reporterId: { in: input.reporterIds } } : {}),
    },
    include: { reporter: true, issue: { include: { app: true } } },
  })
  const reachable = watchers.filter(({ channel, reporter, issue }) => {
    if (reporter.trust === "anonymous" || reporter.blockedAt) return false
    if (channel === "email") return confirmedEmail(reporter) !== null
    // A comment there can be read by others.
    if (channel === "forge") return !issue.confidential
    if (channel === "webhook") return issue.app.webhookUrl !== null
    return true
  })
  const told: typeof reachable = []
  for (const watcher of reachable) {
    const { issue, reporter } = watcher
    const kept = await keptBack(db, input.kind, issue, reporter)
    if (kept !== "all") told.push(watcher)
  }
  if (told.length === 0) return ok({ queued: 0 })
  const { count } = await db.notification.createMany({
    data: told.map((watcher) => ({
      issueId: input.issueId,
      watcherId: watcher.id,
      verdictId: input.verdictId ?? null,
      channel: watcher.channel,
      kind: input.kind,
      payload: { body: input.body },
    })),
  })
  return ok({ queued: count })
}
