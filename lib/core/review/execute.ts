import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type {
  AppliedDecision,
  ApplyDecisionInput,
} from "@/lib/core/contracts/seams"
import { queueFixRun } from "@/lib/core/fix/queue"
import type { Db } from "@/lib/db"

/** The single place a verdict takes effect, for the AI and for people. */
export async function applyDecision(
  db: Db,
  input: ApplyDecisionInput,
): Promise<Result<AppliedDecision>> {
  // TODO(seam:review): every kind's effect. This records the verdict and
  // handles fix and hold only.
  const { decision } = input
  const issue = await db.issue.findUnique({ where: { id: input.issueId } })
  if (!issue) return fail("NOT_FOUND", "That issue does not exist.")

  const verdict = await db.verdict.create({
    data: {
      issueId: issue.id,
      reviewRunId: input.reviewRunId ?? null,
      source: input.source,
      kind: decision.kind,
      repoId: decision.kind === "fix" ? decision.repoId : null,
      closeReason: decision.kind === "close" ? decision.reason : null,
      question: decision.kind === "ask" ? decision.question : null,
      reasoning: decision.reasoning,
      recommended:
        decision.kind === "human_review" ? decision.recommended : undefined,
      state: decision.kind === "human_review" ? "awaiting_review" : "executed",
      decidedById: input.by?.userId ?? null,
      decidedAt: input.by ? (input.now ?? new Date()) : null,
    },
  })
  if (decision.kind === "human_review") {
    await db.issue.update({
      where: { id: issue.id },
      data: { status: "waiting_review" },
    })
  }
  if (decision.kind === "fix") {
    const queued = await queueFixRun(db, {
      issueId: issue.id,
      repoId: decision.repoId,
      verdictId: verdict.id,
    })
    if (!queued.ok) return queued
    await db.issue.update({
      where: { id: issue.id },
      data: { status: "fix_running" },
    })
  }
  return ok({ verdict })
}
