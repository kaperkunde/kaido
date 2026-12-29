import { withIssueLock } from "@/lib/core/issues/lock"
import { giveCard } from "@/lib/core/review/card"
import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"
import { trustActivity, trustNotes } from "@/lib/strings/trust"

import { trustedReports, type Requester } from "./evaluate"

/** A trusted run is checked again when it starts and before it merges. */

export type Lost = "lapsed" | "replied"

/**
 * The reports a trusted run may be built from, or why it is no longer one: the
 * person was removed or a report it used was changed by somebody else
 * ("lapsed"), or the requester has commented since ("replied").
 */
export async function stillTrusted(
  db: Db,
  run: FixRun,
): Promise<{ reports: Requester[] } | { lost: Lost }> {
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: run.issueId },
  })
  const reports = await trustedReports(db, issue)
  const ids = new Set(reports.map((row) => row.reportId))
  const holds =
    reports.some((row) => row.person === run.trustedPerson) &&
    run.trustedReportIds.every((id) => ids.has(id))
  if (!holds) return { lost: "lapsed" }
  return reports.some((row) => row.replied) ? { lost: "replied" } : { reports }
}

export const lostWords = (lost: Lost) => ({
  note: trustNotes[lost],
  activity: trustActivity[lost],
})

/** A run that must not start leaves its issue with a person. */
export async function handToPerson(
  db: Db,
  run: FixRun,
  now: Date,
  why: { note: string; activity: string },
) {
  await withIssueLock(run.issueId, async () => {
    const { count } = await db.issue.updateMany({
      where: { id: run.issueId, status: { not: "closed" } },
      data: { status: "waiting_review" },
    })
    if (count === 0) return
    await db.verdict.updateMany({
      where: { issueId: run.issueId, state: "awaiting_review" },
      data: { state: "replaced" },
    })
    const verdict = await db.verdict.create({
      data: {
        issueId: run.issueId,
        source: "ai",
        kind: "human_review",
        // Approving it gives a pull request: it cannot merge on its own.
        recommended: { kind: "fix", repoId: run.repoId, delivery: "pr" },
        reasoning: why.note,
        trustedName: run.trustedName,
        state: "awaiting_review",
        createdAt: now,
      },
    })
    await giveCard(db, verdict.id)
    await db.activityEntry.create({
      data: {
        issueId: run.issueId,
        type: "status",
        body: why.activity,
        createdAt: now,
      },
    })
  })
}
