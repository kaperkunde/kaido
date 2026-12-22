import { shortRepo } from "@/lib/core/issues/labels"
import { withIssueLock } from "@/lib/core/issues/lock"
import { notifyWatchers } from "@/lib/core/notify"
import type { Db } from "@/lib/db"
import type { FixState } from "@/lib/generated/prisma/client"
import { NOTICES } from "@/lib/strings/review"

const ENDED: Partial<Record<FixState, string>> = {
  merged: "Merged",
  pr_for_human: "A pull request waits for you",
  branch_only: "A branch was pushed",
  failed: "Failed",
  cancelled: "Cancelled",
}

const ACTIVE: FixState[] = [
  "queued",
  "starting",
  "session_running",
  "blocked",
  "branch_pushed",
  "pr_open",
  "waiting_ci",
]

/** A fix run ended (merged, a PR for a person, failed, cancelled). */
export async function fixRunSettled(db: Db, fixRunId: string): Promise<void> {
  const run = await db.fixRun.findUnique({
    where: { id: fixRunId },
    include: { repo: true },
  })
  const word = run && ENDED[run.state]
  if (!run || !word) return

  await withIssueLock(run.issueId, async () => {
    const issue = await db.issue.findUniqueOrThrow({
      where: { id: run.issueId },
    })
    const body = `Fix run #${run.number} on ${shortRepo(run.repo.fullName)}: ${word}`
    const seen = await db.activityEntry.findFirst({
      where: { issueId: issue.id, fixRunId: run.id, body },
    })
    if (seen) return
    await db.activityEntry.create({
      data: { issueId: issue.id, type: "fix_run", fixRunId: run.id, body },
    })

    if (run.state === "merged") {
      if (issue.status === "closed") return
      await db.issue.update({
        where: { id: issue.id },
        data: { status: "closed", closeReason: "fixed", closedAt: new Date() },
      })
      await db.verdict.updateMany({
        where: { issueId: issue.id, state: "awaiting_review" },
        data: { state: "replaced" },
      })
      await notifyWatchers(db, {
        issueId: issue.id,
        kind: "fixed",
        body: NOTICES.fixed,
      })
      return
    }
    // Not fixed yet: back to open, unless something else holds the issue.
    if (issue.status !== "fix_running") return
    const others = await db.fixRun.count({
      where: { issueId: issue.id, id: { not: run.id }, state: { in: ACTIVE } },
    })
    if (others > 0) return
    await db.issue.update({
      where: { id: issue.id },
      data: { status: "open" },
    })
  })
}
