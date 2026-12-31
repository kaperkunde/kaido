import { FINDING } from "@/lib/strings/findings"
import { readSaid } from "@/lib/core/fix/abandon"
import { summaryOr } from "@/lib/core/cards/words"
import type { Ask } from "@/lib/core/contracts/ask"
import { oneLine } from "@/lib/core/fix/claude-sessions"
import { givenTo, handedOver, wantsMove } from "@/lib/core/fix/handover"
import { leftOutOf } from "@/lib/core/fix/keyless"
import { type Rest, restOf } from "@/lib/core/fix/rest"
import { asksPerson } from "@/lib/core/fix/states"
import { eventAt } from "@/lib/core/fix/store"
import { hasNews } from "@/lib/core/intake/exact"
import { issueTitle, shortRepo } from "@/lib/core/issues/labels"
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
import { HANDOVER } from "@/lib/strings/findings"
import { ABANDON, REPRODUCE } from "@/lib/strings/fix"
import { READS } from "@/lib/strings/reads"
import { NOTICES } from "@/lib/strings/review"
import { TRY_AGAIN } from "@/lib/strings/state"

import { giveCard, wouldClose } from "./card"
import { apply } from "./execute"
import { putQuestion } from "./put-question"
import { askAboutRest, askToTryAgain } from "./try-again"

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

/** Whether another fix of its issue is not over. */
const othersAtWork = async (db: Db, run: FixRun): Promise<boolean> =>
  (await db.fixRun.count({
    where: {
      issueId: run.issueId,
      id: { not: run.id },
      reproduceOnly: false,
      state: { in: ACTIVE },
    },
  })) > 0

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
 * Whether the session never had a report: one with something new came in after
 * it was given its task, or was left out of that.
 */
async function unreadReport(db: Db, run: FixRun): Promise<boolean> {
  const since = sessionStart(run)
  if (!since) return false
  return (
    (await hasNews(db, run.issueId, since)) ||
    (!run.trustedPerson &&
      (await db.report.count({ where: await leftOutOf(db, run) })) > 0)
  )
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
            : reason === "not_a_bug" && issue.mainBranch
              ? ABANDON.review.mainBranch
              : null

  if (why === null && reason !== "needs_person") {
    // The session did not judge what it never had: the reviewer looks again.
    if (await unreadReport(db, run)) {
      // The fixer has the issue, so triage does not. A report alone starts no
      // session again: a person says so.
      return askAboutNews(db, run, trusted)
    }
    const closeReason = reason === "already_fixed" ? "fixed" : "not_a_bug"
    await db.verdict.updateMany({
      where: { issueId: issue.id, state: "awaiting_review" },
      data: { state: "replaced" },
    })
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
  const move = await wantsMove(db, run)
  const { draft } = readSaid(run.abandonNote)
  const id = await putQuestion(db, issue.id, {
    reads: next.reads,
    // A person moves it, and the fix there never merges by itself.
    recommended: move
      ? { kind: "fix", repoId: move.repoId, delivery: "pr" }
      : recommended,
    ...(move
      ? {
          ask: {
            summary: move.off
              ? FINDING.moveHere(move)
              : summaryOr(
                  draft.summary ?? "",
                  issue.publicSummary ?? issueTitle(issue.title, undefined),
                ),
            question: FINDING.moveQuestion(move),
            recommended: { action: "fix" },
            options: [],
          } satisfies Ask,
        }
      : {}),
    reasoning: next.notSeen ? `${why} ${READS.askedNotSeen}` : why!,
    fixerNote: run.abandonNote,
    fixerNoteStep: run.step,
    trustedName: trusted,
  })
  if (id) await giveCard(db, id)
}

/** It ended without a change, and a report it never had is there. */
async function askAboutNews(
  db: Db,
  run: FixRun & { repo: Repo },
  trusted: string | null,
): Promise<void> {
  const id = await putQuestion(db, run.issueId, {
    recommended: {
      kind: "fix",
      repoId: run.repoId,
      ...(trusted ? { delivery: "pr" } : {}),
      ...suggestReads(readsOf(run.reads)),
    },
    reasoning: TRY_AGAIN.news,
    fixerNote: run.abandonNote,
    fixerNoteStep: run.step,
    trustedName: trusted,
  })
  if (id) await giveCard(db, id)
}

/**
 * What a merged fix left belongs in another repository of its app: it goes on
 * there, unless a person has to say so. False: they are asked about it.
 */
async function goesOnThere(
  db: Db,
  issue: Issue,
  { open, place, mayGoOn }: Rest,
): Promise<boolean> {
  if (!open || !place?.fixingEnabled || !mayGoOn) return false
  const handed = await handedOver(db, issue.id, place.id)
  if (!handed || handed.needsPerson) return false
  return handOver(
    db,
    issue,
    { repo: place, words: open },
    TRY_AGAIN.goesOnIn(place.fullName, oneLine(open, 600)),
  )
}

/**
 * The fixer gave the issue to another repository of its app. That is a verdict
 * like the reviewer's, so all that holds one back holds here too (`apply`).
 * False: it cannot go there any more.
 */
async function handOver(
  db: Db,
  issue: Issue,
  { repo, words }: { repo: Repo; words: string },
  reasoning = HANDOVER.reason(repo.fullName, oneLine(words, 600)),
): Promise<boolean> {
  await db.issue.update({ where: { id: issue.id }, data: { status: "open" } })
  const applied = await apply(
    db,
    {
      issueId: issue.id,
      source: "ai",
      decision: {
        kind: "fix",
        repoId: repo.id,
        reasoning,
      },
    },
    { byFixer: true },
  )
  return applied.ok
}

/** No failing test, and only reproduced bugs are fixed here: a person. */
async function notReproduced(
  db: Db,
  run: FixRun & { repo: Repo },
  issue: Issue,
): Promise<void> {
  const trusted = await trustedRequest(db, run, issue)
  const id = await putQuestion(db, issue.id, {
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
  })
  if (id) await giveCard(db, id)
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
    const given = await givenTo(db, run)
    const rest = run.reproduceOnly ? null : await restOf(db, run)
    const ending = given
      ? HANDOVER.ended(shortRepo(given.repo.fullName))
      : asksPerson(run)
        ? ABANDON.asked
        : rest
          ? TRY_AGAIN.inPart
          : `${word}${why}`
    const body = `${run.reproduceOnly ? "Reproduce" : "Fix"} run #${run.number} on ${shortRepo(run.repo.fullName)}: ${ending}`
    const seen = await db.activityEntry.findFirst({
      where: { issueId: issue.id, fixRunId: run.id, body },
    })
    // The same run goes on after it ended or asked, and ends again: that finds
    // the issue at work. A merge can be taken back, and come again.
    const again =
      (!run.reproduceOnly &&
        issue.status === "fix_running" &&
        // Its pull request waits, and the issue stays the fixer's: said once.
        run.state !== "pr_for_human") ||
      (run.state === "merged" &&
        issue.status !== "closed" &&
        // What is left of it is asked already.
        !(rest && issue.status === "waiting_review"))
    if (seen && !again) return
    await db.activityEntry.create({
      data: { issueId: issue.id, type: "fix_run", fixRunId: run.id, body },
    })

    // It was only asked to reproduce: the issue is not its to change.
    if (run.reproduceOnly) return
    if (run.state === "merged") {
      if (issue.status === "closed") return
      if (rest) {
        // Another fix at work may do the rest.
        if (await othersAtWork(db, run)) return
        if (await goesOnThere(db, issue, rest)) return
        return askAboutRest(db, run, rest)
      }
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
    // What the fixer asks now goes before anything asked earlier. How a run
    // ended does not: it can end after the issue was given to a person.
    const asks = run.state === "paused" || run.state === "abandoned"
    if (
      issue.status === "closed" ||
      (issue.status === "waiting_reporter" && !asks) ||
      (issue.status === "waiting_review" &&
        run.state === "abandoned" &&
        seen !== null)
    ) {
      return
    }
    if (await othersAtWork(db, run)) return
    if (given && (await handOver(db, issue, given))) return
    if (run.state === "abandoned" || run.state === "paused") {
      return abandoned(db, run, issue)
    }
    if (run.state === "not_reproduced") return notReproduced(db, run, issue)
    if (run.state === "pr_for_human") {
      // Nobody else has it: a person merges it, or says to go on.
      await db.issue.updateMany({
        where: { id: issue.id, status: "open" },
        data: { status: "fix_running" },
      })
      return
    }
    await askToTryAgain(db, issue.id, run)
  })
}
