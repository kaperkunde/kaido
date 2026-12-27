import { ok, type Result } from "@kaperkunde/next-kit"

import type { NotifyInput } from "@/lib/core/contracts/seams"
import type { Db } from "@/lib/db"
import type { Reporter } from "@/lib/generated/prisma/client"

/** The address mail may go to: confirmed ones only. */
export function confirmedEmail(
  reporter: Pick<Reporter, "email" | "emailVerifiedAt" | "trust">,
): string | null {
  return reporter.emailVerifiedAt || reporter.trust === "verified_email"
    ? reporter.email
    : null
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
  if (reachable.length === 0) return ok({ queued: 0 })
  const { count } = await db.notification.createMany({
    data: reachable.map((watcher) => ({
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
