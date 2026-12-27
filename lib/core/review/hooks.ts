import { readSaid } from "@/lib/core/fix/abandon"
import { oneLine } from "@/lib/core/fix/claude-sessions"
import { asksPerson } from "@/lib/core/fix/states"
import { eventAt } from "@/lib/core/fix/store"
import { hasNews } from "@/lib/core/intake/exact"
import { shortRepo } from "@/lib/core/issues/labels"
import { withIssueLock } from "@/lib/core/issues/lock"
import { notifyWatchers } from "@/lib/core/notify"
import { readsAfter, readsOf, suggestReads } from "@/lib/core/repos/reads"
import { trustedReports } from "@/lib/core/trust/evaluate"
import type { Decision } from "@/lib/core/contracts/verdict"
import type { Db } from "@/lib/db"
import type {
  FixRun,
  FixState,
  Issue,
  Repo,
} from "@/lib/generated/prisma/client"
import { ABANDON, REPRODUCE } from "@/lib/strings/fix"
import { READS } from "@/lib/strings/reads"
import { NOTICES } from "@/lib/strings/review"

import { decisionOf, giveCard } from "./card"

const ENDED: Partial<Record<FixState, string>> = {
  merged: "Merged",
  pr_for_human: "A pull request waits for you",
  branch_only: "A branch was pushed",
  failed: "Failed",
  cancelled: "Cancelled",
  abandoned: "Abandoned",
  paused: "Paused",
  reproduced: "Reproduced",
  not_reproduced: "Not reproduced",
  passed: "Passes again",
}

const ACTIVE: FixState[] = [
  "queued",
  "starting",
  "session_running",
  "blocked",
  "branch_pushed",
  "pr_open",
  "waiting_ci",
  "waiting_outside",
]

/** When the run's last session started, with the task as it was then. */
const sessionStart = (run: FixRun) => eventAt(run, "Session started")

/** Whether an admin's comment for the fixer did not reach a run in time. */
async function unreadComment(db: Db, run: FixRun): Promise<boolean> {
  const comments = await db.activityEntry.findMany({
    where: { issueId: run.issueId, type: "fixer_comment" },
    select: { deliveries: { where: { fixRunId: run.id } } },
  })
  // Its last word answers what was sent before it. Without a time for that,
  // only what was in its task counts as read.
  const read = run.abandonSaidAt ?? sessionStart(run)
  return comments.some(
    ({ deliveries: [delivery] }) =>
      !delivery?.sentAt || !read || delivery.sentAt > read,
  )
}

/**
 * Whether a report with something new came in after the session was given its
 * task.
 */
async function unreadReport(db: Db, run: FixRun): Promise<boolean> {
  const since = sessionStart(run)
  return since ? hasNews(db, run.issueId, since) : false
}

/** Whose trusted request this is or was; null for an ordinary one. */
async function trustedRequest(
  db: Db,
  run: FixRun,
  issue: Issue,
): Promise<string | null> {
  if (run.trustedName) return run.trustedName
  // A person's approval is a verdict of its own, without the name.
  const verdict = await db.verdict.findFirst({
    where: { issueId: issue.id, trustedName: { not: null } },
    orderBy: { createdAt: "desc" },
  })
  if (verdict) return verdict.trustedName
  return (await trustedReports(db, issue))[0]?.name ?? null
}

/** Whether the session that asks would rather close the issue. */
function wouldClose(note: string | null): boolean {
  const { advice, draft } = readSaid(note)
  const asked = draft.recommended && decisionOf(draft.recommended.action)
  return advice !== null || asked?.kind === "close"
}

/**
 * The fixer ended without a change. Its reason, from a closed list, closes the
 * issue or hands it to a person. Its own words reach the team only.
 *
 * What is fixed already is closed for everyone: a trusted request too, as there
 * is nothing left to decide. That one works as it should is not for the fixer
 * to say to somebody trusted. Never is a fix suggested where the fixer just
 * found nothing to fix.
 */
async function abandoned(
  db: Db,
  run: FixRun & { repo: Repo },
  issue: Issue,
): Promise<void> {
  const reason = run.abandonReason!
  const trusted = await trustedRequest(db, run, issue)
  // They said fix, so they hear that there is nothing to fix.
  const approved =
    reason === "not_a_bug" &&
    run.verdictId !== null &&
    (await db.verdict.count({
      where: { id: run.verdictId, source: "human" },
    })) > 0
  // Why a person has to look, or null when Kaido may close the issue.
  const why =
    reason === "needs_person"
      ? wouldClose(run.abandonNote)
        ? ABANDON.review.advises
        : ABANDON.review.needs_person
      : trusted && reason !== "already_fixed"
        ? ABANDON.review.trusted
        : (await unreadComment(db, run))
          ? ABANDON.review.comment
          : approved
            ? ABANDON.review.approved
            : null
  await db.verdict.updateMany({
    where: { issueId: issue.id, state: "awaiting_review" },
    data: { state: "replaced" },
  })

  if (why === null && reason !== "needs_person") {
    // The session did not judge what it never had: the reviewer looks again.
    if (await unreadReport(db, run)) {
      await db.issue.update({
        where: { id: issue.id },
        data: { status: "open" },
      })
      return
    }
    const closeReason = reason === "already_fixed" ? "fixed" : "not_a_bug"
    await db.issue.update({
      where: { id: issue.id },
      data: { status: "closed", closeReason, closedAt: new Date() },
    })
    // For the team: the watchers hear it in Kaido's words.
    const [where = ""] = (run.abandonNote ?? "").split("\n")
    await db.activityEntry.create({
      data: {
        issueId: issue.id,
        type: "status",
        body: ABANDON.closed[closeReason](oneLine(where, 300)),
      },
    })
    await notifyWatchers(db, {
      issueId: issue.id,
      kind: closeReason === "fixed" ? "fixed" : "closed",
      body: NOTICES.closed[closeReason],
    })
    return
  }

  await db.issue.update({
    where: { id: issue.id },
    data: { status: "waiting_review" },
  })
  const next = await readsAfter(db, issue.orgId, run.repo, run)
  // There may be something to fix after all, so nothing is suggested.
  const news = reason !== "needs_person" && (await unreadReport(db, run))
  const recommended: Decision | undefined =
    reason !== "needs_person"
      ? news
        ? { kind: "hold" }
        : {
            kind: "close",
            reason: reason === "already_fixed" ? "fixed" : "not_a_bug",
          }
      : trusted
        ? // What is suggested for a trusted request cannot merge on its own.
          {
            kind: "fix",
            repoId: run.repoId,
            delivery: "pr",
            ...suggestReads(next.reads),
          }
        : undefined
  const verdict = await db.verdict.create({
    data: {
      issueId: issue.id,
      source: "ai",
      kind: "human_review",
      reads: next.reads,
      recommended,
      reasoning: next.notSeen ? `${why} ${READS.askedNotSeen}` : why!,
      fixerNote: run.abandonNote,
      fixerNoteStep: run.step,
      trustedName: trusted,
      state: "awaiting_review",
    },
  })
  await giveCard(db, verdict.id)
}

/** No failing test, and only reproduced bugs are fixed here: a person. */
async function notReproduced(
  db: Db,
  run: FixRun & { repo: Repo },
  issue: Issue,
): Promise<void> {
  const trusted = await trustedRequest(db, run, issue)
  await db.verdict.updateMany({
    where: { issueId: issue.id, state: "awaiting_review" },
    data: { state: "replaced" },
  })
  await db.issue.update({
    where: { id: issue.id },
    data: { status: "waiting_review" },
  })
  const verdict = await db.verdict.create({
    data: {
      issueId: issue.id,
      source: "ai",
      kind: "human_review",
      recommended: {
        kind: "fix",
        repoId: run.repoId,
        ...suggestReads(readsOf(run.reads)),
        // As this run would have landed; never a merge for a trusted request.
        ...(trusted || (run.strategy === "pr" && run.repo.strategy !== "pr")
          ? { delivery: "pr" }
          : run.deliveryByRules
            ? { delivery: run.strategy }
            : {}),
      },
      reasoning: run.error ? REPRODUCE.unused : REPRODUCE.review,
      fixerNote: run.testNote,
      fixerNoteStep: "reproduce",
      trustedName: trusted,
      state: "awaiting_review",
    },
  })
  await giveCard(db, verdict.id)
}

/** A fix run ended (merged, a PR for a person, failed, cancelled) or paused. */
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
    const why =
      run.state === "abandoned" && run.abandonReason
        ? `, ${ABANDON.reason[run.abandonReason]}`
        : ""
    const ending = asksPerson(run) ? ABANDON.asked : `${word}${why}`
    const body = `${run.reproduceOnly ? "Reproduce" : "Fix"} run #${run.number} on ${shortRepo(run.repo.fullName)}: ${ending}`
    const seen = await db.activityEntry.findFirst({
      where: { issueId: issue.id, fixRunId: run.id, body },
    })
    // A run can ask, or reach a person, more than once: the second time finds
    // the issue at work.
    const again =
      (run.state === "paused" || run.state === "pr_for_human") &&
      issue.status === "fix_running"
    if (seen && !again) return
    await db.activityEntry.create({
      data: { issueId: issue.id, type: "fix_run", fixRunId: run.id, body },
    })

    // It was only asked to reproduce: the issue is not its to change.
    if (run.reproduceOnly) return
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
      where: {
        issueId: issue.id,
        id: { not: run.id },
        reproduceOnly: false,
        state: { in: ACTIVE },
      },
    })
    if (others > 0) return
    if (run.state === "abandoned" || run.state === "paused") {
      return abandoned(db, run, issue)
    }
    if (run.state === "not_reproduced") return notReproduced(db, run, issue)
    await db.issue.update({
      where: { id: issue.id },
      data: { status: "open" },
    })
  })
}
