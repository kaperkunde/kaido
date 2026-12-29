import { withIssueLock } from "@/lib/core/issues/lock"
import { giveCard } from "@/lib/core/review/card"
import { putQuestion } from "@/lib/core/review/put-question"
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
    const id = await putQuestion(db, run.issueId, {
      // Approving it gives a pull request: it cannot merge on its own.
      recommended: { kind: "fix", repoId: run.repoId, delivery: "pr" },
      reasoning: why.note,
      trustedName: run.trustedName,
      createdAt: now,
    })
    if (!id) return
    await giveCard(db, id)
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
