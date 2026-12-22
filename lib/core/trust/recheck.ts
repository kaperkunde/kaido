import { withIssueLock } from "@/lib/core/issues/lock"
import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"
import { trustActivity, trustNotes } from "@/lib/strings/trust"

import { trustedReports, type Requester } from "./evaluate"

/** A trusted run is checked again when it starts and before it merges. */

/**
 * The reports a trusted run may be built from, or null once it is no longer
 * trusted: the person was removed, or a report it used was changed by somebody
 * else.
 */
export async function stillTrusted(
  db: Db,
  run: FixRun,
): Promise<Requester[] | null> {
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: run.issueId },
  })
  const now = await trustedReports(db, issue)
  const ids = new Set(now.map((row) => row.reportId))
  const holds =
    now.some((row) => row.person === run.trustedPerson) &&
    run.trustedReportIds.every((id) => ids.has(id))
  return holds ? now : null
}

/** A run that must not start leaves its issue with a person. */
export async function handToPerson(db: Db, run: FixRun, now: Date) {
  await withIssueLock(run.issueId, async () => {
    const { count } = await db.issue.updateMany({
      where: { id: run.issueId, status: { in: ["open", "fix_running"] } },
      data: { status: "waiting_review" },
    })
    if (count === 0) return
    await db.verdict.create({
      data: {
        issueId: run.issueId,
        source: "ai",
        kind: "human_review",
        recommended: { kind: "fix", repoId: run.repoId },
        reasoning: trustNotes.lapsed,
        state: "awaiting_review",
        createdAt: now,
      },
    })
    await db.activityEntry.create({
      data: {
        issueId: run.issueId,
        type: "status",
        body: trustActivity.lapsed,
        createdAt: now,
      },
    })
  })
}
