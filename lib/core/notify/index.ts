import { ok, type Result } from "@kaperkunde/next-kit"

import type { NotifyInput } from "@/lib/core/contracts/seams"
import type { Db } from "@/lib/db"

/** Puts one row in the outbox for each watcher who can be told. */
export async function notifyWatchers(
  db: Db,
  input: NotifyInput,
): Promise<Result<{ queued: number }>> {
  // TODO(seam:review)
  const watchers = await db.watcher.findMany({
    where: {
      issueId: input.issueId,
      channel: { not: "none" },
      ...(input.reporterIds ? { reporterId: { in: input.reporterIds } } : {}),
    },
  })
  const { count } = await db.notification.createMany({
    data: watchers.map((watcher) => ({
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
