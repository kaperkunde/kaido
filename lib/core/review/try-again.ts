import type { Ask } from "@/lib/core/contracts/ask"
import { cutAsk } from "@/lib/core/fix/ask"
import { oneLine } from "@/lib/core/fix/claude-sessions"
import { FINAL_STATES } from "@/lib/core/fix/states"
import { timelineOf } from "@/lib/core/fix/store"
import { asReads, readsOf } from "@/lib/core/repos/reads"
import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"
import { CARD } from "@/lib/strings/review"
import { TRY_AGAIN } from "@/lib/strings/state"

import { aboutIssue } from "./card"

/**
 * A fix that ended without solving its issue is a question to a person, never
 * an issue that nobody has. It stands like any other question: a verdict that
 * waits, with its card.
 */

/** The fixer's last run for an issue. One that only reproduces is none. */
export const lastFix = (db: Db, issueId: string) =>
  db.fixRun.findFirst({
    where: { issueId, reproduceOnly: false },
    orderBy: { number: "desc" },
  })

/** Why it did not solve its issue, in a sentence. */
export function whyOf(run: FixRun | null): string {
  if (!run || run.state === "merged") return TRY_AGAIN.reopened
  if (run.state === "branch_only") {
    return TRY_AGAIN.branch(run.branch ?? TRY_AGAIN.itsBranch)
  }
  const said = run.state === "failed" ? run.error : run.outcome
  const last = timelineOf(run).at(-1)?.detail
  const why = (said === "Stopped" ? last : said) ?? last ?? ""
  return TRY_AGAIN.ended(run.state === "failed", why)
}

/** With the issue's lock, for an open issue. */
export async function askToTryAgain(
  db: Db,
  issueId: string,
  run: FixRun | null,
  now = new Date(),
  /** A person opened the issue again: that is why, not how the run ended. */
  reopened = false,
): Promise<void> {
  const repoId = run?.repoId
  const repo =
    repoId &&
    (await db.repo.findFirst({ where: { id: repoId, fixingEnabled: true } }))
  await db.verdict.updateMany({
    where: { issueId, state: "awaiting_review" },
    data: { state: "replaced" },
  })
  const reads =
    run && FINAL_STATES.includes(run.state) ? readsOf(run.reads) : []
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: issueId },
    include: { reports: { orderBy: { createdAt: "asc" }, take: 1 } },
  })
  const why = whyOf(reopened ? null : run)
  // Nothing here is a model's to say: the card is whole at once.
  const ask: Ask = cutAsk({
    summary: aboutIssue(issue),
    why: oneLine(why, 400),
    question: repo ? TRY_AGAIN.question : CARD.question.hold,
    recommended: { action: repo ? "fix" : "hold" },
    options: [],
  })
  await db.verdict.create({
    data: {
      issueId,
      source: "ai",
      kind: "human_review",
      recommended: repo
        ? {
            kind: "fix",
            repoId: repo.id,
            // A trusted request never merges by itself after a person's yes.
            ...(run?.trustedName || run?.strategy === "pr"
              ? { delivery: "pr" as const }
              : {}),
            ...(reads.length > 0 ? { reads: asReads(reads) } : {}),
          }
        : { kind: "hold" },
      reasoning: why,
      ask,
      trustedName: run?.trustedName ?? null,
      state: "awaiting_review",
      createdAt: now,
    },
  })
  await db.issue.update({
    where: { id: issueId },
    data: { status: "waiting_review" },
  })
}
