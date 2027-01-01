import { dropUnfiled } from "@/lib/core/fix/unfiled"
import { movesTo } from "@/lib/core/issues/move"
import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Ask } from "@/lib/core/contracts/ask"
import type {
  AppliedDecision,
  ApplyDecisionInput,
  Decider,
} from "@/lib/core/contracts/seams"
import {
  isBareHold,
  verdictInputSchema,
  type Decision,
  type Delivery,
  type Reads,
  type VerdictInput,
} from "@/lib/core/contracts/verdict"
import { recommendationId, verdictOf } from "@/lib/core/review/recommendation"
import { actionOf, cardOf, giveCard } from "@/lib/core/review/card"
import { holdTarget, type WaitTarget } from "@/lib/core/review/hold"
import {
  cannotReopen,
  reopenNeedsPerson,
  reopenWith,
} from "@/lib/core/review/reopen"
import {
  deliveryChoice,
  keptDelivery,
  type DeliveryRepo,
} from "@/lib/core/fix/delivery"
import { handedOver } from "@/lib/core/fix/handover"
import { fromKeyless } from "@/lib/core/fix/keyless"
import { findingNeedsPerson, untrustedNeedsPerson } from "@/lib/core/fix/origin"
import { endRuns } from "@/lib/core/fix/end"
import { goesOnWithFix, liveRun } from "@/lib/core/fix/live"
import { holdRunFor } from "@/lib/core/fix/person-wait"
import { queueFixRun } from "@/lib/core/fix/queue"
import { endPaused } from "@/lib/core/fix/settle"
import { endHold, hold } from "@/lib/core/issues/hold"
import {
  decisionLabel,
  readRecommended,
  shortRepo,
} from "@/lib/core/issues/labels"
import { withIssueLock } from "@/lib/core/issues/lock"
import { reviewedRating } from "@/lib/core/issues/triage"
import { notifyWatchers } from "@/lib/core/notify"
import { usedBy } from "@/lib/core/repos/links"
import {
  asReads,
  checkReads,
  needsPerson,
  readOptions,
  readsOf,
  sameRepo,
  type ReadRepo,
} from "@/lib/core/repos/reads"
import { recordSpam } from "@/lib/core/reporters/spam"
import { onlyTrustedWords } from "@/lib/core/trust/evaluate"
import { trustedVerdict, type Trusted } from "@/lib/core/trust/verdict"
import type { Db } from "@/lib/db"
import type { Issue, IssueStatus, Verdict } from "@/lib/generated/prisma/client"
import { forgeErrors } from "@/lib/strings/forge"
import { READS } from "@/lib/strings/reads"
import { HOLD, KEYLESS_APPROVAL, NOTICES } from "@/lib/strings/review"
import { confidentialCopy, trustActivity } from "@/lib/strings/trust"

export type ApplyOptions = {
  /** The issue's `updatedAt` when the reviewer read it. */
  expectedUpdatedAt?: Date
  /** A person asked for a new review of an issue that waits for them. */
  replaceAwaiting?: boolean
  /** Kaido's own stand-in for an answer it could not use: no verdict at all. */
  unanswered?: boolean
  /** Why a person has to look before the AI's verdict takes effect. */
  held?: string
  /** The same, where it would send the reporter a question. */
  heldQuestion?: string
  /**
   * A duplicate of another app's issue. Its watchers stay: they are that app's.
   * Only for what a person sent there (`fix/refile.ts`).
   */
  acrossApps?: boolean
  /** The fixer itself gives the issue to another repository of its app. */
  byFixer?: boolean
  /** What the reviewer would ask a person, should one have to look. */
  card?: { ask: Ask | null; summary: string | null }
}

const STATUS_AFTER: Record<VerdictInput["kind"], IssueStatus> = {
  fix: "fix_running",
  ask: "waiting_reporter",
  close: "closed",
  duplicate: "closed",
  hold: "open",
  human_review: "waiting_review",
}

const changed = () =>
  fail("CONFLICT", "The issue changed in the meantime. Look at it again.")

const fixRepoRows = (db: Db, appId: string) =>
  db.repo.findMany({
    where: {
      ...usedBy(appId),
      fixingEnabled: true,
      connection: { provider: "github" },
    },
    orderBy: { fullName: "asc" },
  })

/** The repositories of an app that a fix may be sent to. */
export async function fixRepos(db: Db, appId: string) {
  return (await fixRepoRows(db, appId)).map(fixRepoView)
}

/**
 * The same, with what each one's fixer is told: for the reviewer's prompt
 * alone, never for an answer or a reporter.
 */
export async function fixReposToReview(db: Db, appId: string) {
  return (await fixRepoRows(db, appId)).map((repo) => ({
    ...fixRepoView(repo),
    delivery: deliveryChoice(repo),
    instructions: repo.fixerInstructions,
    companions: repo.companions,
    companionsInSession: repo.companionsInSession,
  }))
}

/** A repository as a verdict sees it: its name and what may be picked for it. */
export function fixRepoView(
  repo: DeliveryRepo & {
    id: string
    fullName: string
    private: boolean | null
  },
) {
  return {
    id: repo.id,
    fullName: repo.fullName,
    private: repo.private,
    // A person can also restore the repository's usual automatic merge.
    delivery: deliveryChoice({
      ...repo,
      rulesChooseDelivery:
        repo.rulesChooseDelivery || repo.strategy === "merge_dev",
    }),
  }
}

/** The other issue of a `duplicate`, following earlier duplicates. */
export async function duplicateTarget(
  db: Db,
  issue: Pick<Issue, "id" | "orgId" | "appId">,
  number: number,
  acrossApps = false,
): Promise<Result<{ target: Issue }>> {
  let target = await db.issue.findUnique({
    where: { orgId_number: { orgId: issue.orgId, number } },
  })
  const seen = new Set<string>()
  while (target?.duplicateOfId && !seen.has(target.id)) {
    seen.add(target.id)
    target = await db.issue.findUnique({
      where: { id: target.duplicateOfId },
    })
  }
  if (!target || (!acrossApps && target.appId !== issue.appId)) {
    return fail("INVALID", `This app has no issue #${number}.`, {
      field: "duplicateOf",
    })
  }
  if (target.id === issue.id) {
    return fail("INVALID", "An issue cannot be a duplicate of itself.", {
      field: "duplicateOf",
    })
  }
  return ok({ target })
}

async function isSame(
  db: Db,
  issue: Issue,
  latest: Verdict,
  decision: VerdictInput,
): Promise<boolean> {
  if (latest.source !== "human" || latest.state !== "executed") return false
  if (latest.kind !== decision.kind) return false
  if (issue.status !== STATUS_AFTER[decision.kind]) return false
  if (decision.kind === "fix" && latest.repoId !== decision.repoId) return false
  // Another delivery than the recorded one is a change, not a second click.
  if (
    decision.kind === "fix" &&
    decision.delivery &&
    latest.delivery &&
    decision.delivery !== latest.delivery
  ) {
    return false
  }
  if (decision.kind === "fix" && decision.reads) {
    const had = readsOf(latest.reads)
    const same =
      had.length === decision.reads.length &&
      decision.reads.every((read) =>
        had.some((row) => sameRepo(row.repo, read.repo)),
      )
    if (!same) return false
  }
  if (decision.kind === "close" && latest.closeReason !== decision.reason) {
    return false
  }
  if (decision.kind === "ask" && latest.question !== decision.question) {
    return false
  }
  if (decision.kind === "duplicate") {
    const target = await duplicateTarget(db, issue, decision.duplicateOf)
    if (!target.ok || target.target.id !== latest.duplicateOfId) return false
    // It was closed without that: no second click.
    if (decision.reopen && target.target.status === "closed") return false
  }
  if (decision.kind === "hold") {
    const found = await holdTarget(db, issue, decision)
    if (!found.ok) return false
    const { issue: other, pull } = found.target ?? { issue: null, pull: null }
    if ((other?.id ?? null) !== latest.waitsForId) return false
    if ((pull?.number ?? null) !== latest.waitsForPull) return false
    if (pull && pull.repo.id !== latest.waitsForRepoId) return false
  }
  return true
}

/**
 * The delivery the reviewer's open suggestion named for this repository. A
 * person who takes it unchanged takes the rules' choice.
 */
async function suggested(
  db: Db,
  issueId: string,
  repoId: string,
): Promise<Delivery | null> {
  const latest = await db.verdict.findFirst({
    where: { issueId, state: { not: "replaced" } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  })
  // On a trusted request "pull request" is Kaido's choice, not the rules'.
  const recommended =
    latest?.source === "ai" && !latest.trustedName
      ? readRecommended(latest.recommended)
      : null
  return recommended?.kind === "fix" && recommended.repoId === repoId
    ? (recommended.delivery ?? null)
    : null
}

/** The decision with what its fix, or the fix it suggests, reads. */
function withReads(decision: VerdictInput, reads: Reads): VerdictInput {
  const set = <T extends object>(fix: T) => ({
    ...fix,
    reads: reads.length > 0 ? reads : undefined,
  })
  if (decision.kind === "fix") return set(decision)
  return decision.kind === "human_review" && decision.recommended.kind === "fix"
    ? { ...decision, recommended: set(decision.recommended) }
    : decision
}

/** The decision as a suggestion, with why a person has to look at it. */
function heldBack(
  decision: VerdictInput,
  why: string,
  trusted: Trusted | null,
): VerdictInput {
  const { reasoning, ...effect } = decision
  const recommended =
    effect.kind === "human_review" ? effect.recommended : effect
  return {
    kind: "human_review",
    // What a person is offered for a trusted request never merges by itself.
    recommended:
      trusted && recommended.kind === "fix"
        ? { ...recommended, delivery: "pr" }
        : recommended,
    reasoning: [why, reasoning].filter(Boolean).join(" "),
  }
}

/**
 * What a fix reads, held against the forge. A person hears about a name that
 * is not there. The AI issue reviewer's is left out, and where a report could
 * have steered its choice to something that may leak, a person approves first.
 */
async function settleReads(
  db: Db,
  issue: Issue,
  decision: VerdictInput,
  source: ApplyDecisionInput["source"],
  trusted: Trusted | null,
): Promise<Result<{ decision: VerdictInput; reads: ReadRepo[] }>> {
  const fix = decision.kind === "human_review" ? decision.recommended : decision
  if (fix.kind !== "fix" || !fix.reads?.length) {
    return ok({ decision, reads: [] })
  }
  const fixed = await db.repo.findFirst({
    where: { id: fix.repoId, orgId: issue.orgId },
  })
  // Refused further on.
  if (!fixed) return ok({ decision, reads: [] })
  let checked = await checkReads(db, issue.orgId, fixed, fix.reads)
  if (source === "human") {
    if (!checked.ok) return checked
    if (checked.gone.length > 0) {
      return fail("INVALID", READS.notSeen(checked.gone), { field: "reads" })
    }
  } else if (!checked.ok) {
    checked = ok({
      reads: fix.reads.map((read) => ({ ...read, private: null })),
      gone: [],
      fixedPrivate: null,
    })
  }
  const { reads } = checked
  const settled = withReads(decision, asReads(reads))
  if (
    source === "human" ||
    settled.kind !== "fix" ||
    needsPerson(checked, (await readOptions(db, issue.orgId))(issue.appId))
      .length === 0 ||
    (trusted && (await onlyTrustedWords(db, issue)))
  ) {
    return ok({ decision: settled, reads })
  }
  return ok({ reads, decision: heldBack(settled, READS.approval, trusted) })
}

/** Closes into another issue: its watchers move over and are told. */
async function moveWatchers(
  db: Db,
  from: Issue,
  to: Issue,
  verdictId: string,
): Promise<void> {
  const watching = await db.watcher.findMany({ where: { issueId: from.id } })
  if (watching.length === 0) return
  const already = new Set(
    (await db.watcher.findMany({ where: { issueId: to.id } })).map(
      (watcher) => watcher.reporterId,
    ),
  )
  await db.watcher.updateMany({
    where: {
      issueId: from.id,
      reporterId: { notIn: [...already] },
    },
    data: { issueId: to.id },
  })
  await db.watcher.deleteMany({ where: { issueId: from.id } })
  await notifyWatchers(db, {
    issueId: to.id,
    kind: "merged",
    body: NOTICES.merged(to.number),
    verdictId,
    reporterIds: watching.map((watcher) => watcher.reporterId),
  })
}

async function countSpam(db: Db, issueId: string): Promise<void> {
  const reporters = await db.report.findMany({
    where: { issueId },
    distinct: ["reporterId"],
    select: { reporterId: true },
  })
  for (const { reporterId } of reporters) await recordSpam(db, reporterId)
}

/** For who holds the issue's lock already. Others: `applyDecision`. */
export async function apply(
  db: Db,
  input: ApplyDecisionInput,
  options: ApplyOptions,
): Promise<Result<AppliedDecision>> {
  const parsed = verdictInputSchema.safeParse(input.decision)
  if (!parsed.success) return fail("INVALID", "That verdict is not valid.")
  let decision = parsed.data

  const issue = await db.issue.findUnique({
    where: { id: input.issueId },
    include: { app: true },
  })
  if (!issue) return fail("NOT_FOUND", "That issue does not exist.")
  // Everything but closing works per app, so the app comes first.
  if (
    issue.appUndecided &&
    (input.source === "ai" || decision.kind !== "close")
  ) {
    return fail("CONFLICT", forgeErrors.chooseApp)
  }
  const now = input.now ?? new Date()
  if (
    options.expectedUpdatedAt &&
    issue.updatedAt.getTime() !== options.expectedUpdatedAt.getTime()
  ) {
    return changed()
  }

  let trusted: Trusted | null = null
  let held: string | null = null
  /** Its fix is one that a person merges, whatever the rules picked. */
  let asPullRequest = false
  /** The fixer's run that is not over: one for each issue. */
  const live = await liveRun(db, issue.id)
  if (input.source === "ai") {
    // Triage never decides over the fixer, nor over a person's hold.
    if (issue.heldAt || (issue.fixerSince && !options.byFixer)) {
      return changed()
    }
    if (issue.status === "closed" || issue.status === "fix_running") {
      return changed()
    }
    if (issue.status === "waiting_review" && !options.replaceAwaiting) {
      return changed()
    }
    const handed =
      decision.kind === "fix"
        ? await handedOver(db, issue.id, decision.repoId)
        : null
    trusted = await trustedVerdict(
      db,
      issue,
      decision,
      options.unanswered,
      handed !== null,
    )
    const finding =
      !trusted && decision.kind === "fix" && !issue.app.alwaysReviewFixes
        ? await findingNeedsPerson(db, issue.id, decision.repoId)
        : null
    // Trust goes before "always ask before fixing".
    if (trusted) {
      decision = trusted.decision
      // The reviewer read what others wrote as well.
      if (decision.kind === "fix" && !(await onlyTrustedWords(db, issue))) {
        decision = { ...decision, delivery: "pr" }
        asPullRequest = true
      }
    } else if (decision.kind === "fix" && issue.app.alwaysReviewFixes) {
      const { reasoning, ...recommended } = decision
      decision = { kind: "human_review", recommended, reasoning }
    } else if (finding) {
      decision = heldBack(decision, finding, null)
    } else if (decision.kind === "fix" && (await fromKeyless(db, issue.id))) {
      decision = heldBack(decision, KEYLESS_APPROVAL, null)
    } else if (decision.kind === "fix") {
      const untrusted = await untrustedNeedsPerson(db, issue.id)
      if (untrusted) decision = heldBack(decision, untrusted, null)
    }
    if (handed?.needsPerson) {
      decision = heldBack(decision, handed.needsPerson, trusted)
    }
    // Trust may have made something else of a question by now.
    const { kind } =
      decision.kind === "human_review" ? decision.recommended : decision
    held =
      [options.held, kind === "ask" ? options.heldQuestion : null]
        .filter(Boolean)
        .join(" ") || null
    if (held) decision = heldBack(decision, held, trusted)
    // Also where a person is asked already: the card says why it was closed.
    const effect =
      decision.kind === "human_review" ? decision.recommended : decision
    if (effect.kind === "duplicate") {
      const into = await duplicateTarget(db, issue, effect.duplicateOf)
      const why = [
        into.ok && effect.reopen && into.target.status === "closed" && !trusted
          ? await reopenNeedsPerson(db, issue, into.target)
          : null,
        // A report that only looks like it could bury a finding.
        into.ok &&
        decision.kind === "duplicate" &&
        issue.confidential &&
        !into.target.confidential
          ? confidentialCopy.intoOpen
          : null,
      ]
        .filter(Boolean)
        .join(" ")
      if (why) decision = heldBack(decision, why, trusted)
    }
    // One that ends with nothing but a person is that person's to begin.
    if (decision.kind === "hold" && isBareHold(decision)) {
      const { reasoning, ...recommended } = decision
      decision = { kind: "human_review", recommended, reasoning }
    }
  } else {
    if (decision.kind === "hold" && isBareHold(decision)) {
      const done = await hold(db, {
        issueId: issue.id,
        by: input.by ?? { userId: "", name: "" },
        now,
        reasoning: decision.reasoning,
      })
      return done.ok ? ok({ verdict: done.verdict }) : done
    }
    const latest = await db.verdict.findFirst({
      where: { issueId: issue.id, state: { not: "replaced" } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    })
    // Fix goes on with a run that waits, also where a person said it before.
    const rests = live !== null && goesOnWithFix(live)
    if (
      latest &&
      !(rests && decision.kind === "fix") &&
      (await isSame(db, issue, latest, decision))
    ) {
      return ok({ verdict: latest })
    }
    if (issue.status === "closed") {
      return fail("CONFLICT", "The issue is closed. Reopen it first.")
    }
    if (
      issue.status === "fix_running" &&
      live !== null &&
      !(rests && (decision.kind === "fix" || decision.kind === "ask")) &&
      decision.kind !== "close" &&
      decision.kind !== "duplicate" &&
      decision.kind !== "hold"
    ) {
      return fail("CONFLICT", "A fix is running for this issue.")
    }
    // A trusted request held for a person does not merge unless they say so.
    if (
      decision.kind === "fix" &&
      !decision.delivery &&
      latest?.state === "awaiting_review" &&
      latest.trustedName
    ) {
      decision = { ...decision, delivery: "pr" }
    }
    // An answer keeps what the run that asked had.
    if (
      decision.kind === "fix" &&
      !decision.reads &&
      latest?.state === "awaiting_review"
    ) {
      decision = { ...decision, reads: asReads(readsOf(latest.reads)) }
    }
  }
  const settled = await settleReads(db, issue, decision, input.source, trusted)
  if (!settled.ok) return settled
  decision = settled.decision

  const effect: Decision | null =
    decision.kind === "human_review" ? decision.recommended : decision
  let repoName: string | null = null
  let delivery: Delivery | null = null
  let deliveryByRules = false
  // A suggestion names only a delivery that can still be had.
  let recommended =
    decision.kind === "human_review" ? decision.recommended : undefined
  if (effect.kind === "fix") {
    const repo = await db.repo.findFirst({
      where: {
        id: effect.repoId,
        ...usedBy(issue.appId),
        fixingEnabled: true,
        connection: { provider: "github" },
      },
    })
    // Suggested only: the issue would move to the app that uses that one.
    const move =
      !repo && decision.kind === "human_review" && input.source === "ai"
        ? await movesTo(db, issue, effect.repoId)
        : null
    if (!repo && !move) {
      return fail("INVALID", "Fixing is not set up for that repository.", {
        field: "repoId",
      })
    }
    if (repo) {
      repoName = shortRepo(repo.fullName)
      if (recommended?.kind === "fix") {
        const kept = keptDelivery(repo, recommended.delivery)
        recommended = {
          kind: "fix",
          repoId: recommended.repoId,
          ...(kept ? { delivery: kept } : {}),
          ...(recommended.reads ? { reads: recommended.reads } : {}),
          ...(recommended.tools ? { tools: recommended.tools } : {}),
        }
      }
      if (decision.kind === "fix") {
        delivery = keptDelivery(repo, decision.delivery)
        deliveryByRules =
          delivery !== null &&
          !asPullRequest &&
          (input.source === "ai" ||
            (await suggested(db, issue.id, decision.repoId)) === delivery)
      }
    }
  }
  let target: Issue | null = null
  let reopens = false
  if (effect.kind === "duplicate") {
    const found = await duplicateTarget(
      db,
      issue,
      effect.duplicateOf,
      options.acrossApps,
    )
    if (!found.ok) return found
    target = found.target
    reopens = effect.reopen === true && target.status === "closed"
    const no = reopens ? cannotReopen(issue, target) : null
    if (no) return fail("INVALID", no, { field: "reopen" })
  }
  let waits: WaitTarget | null = null
  if (effect.kind === "hold") {
    const found = await holdTarget(db, issue, effect, now)
    if (!found.ok) return found
    waits = found.target
    if (waits?.pull && live && live.repoId !== waits.pull.repo.id) {
      return fail("CONFLICT", HOLD.fixerElsewhere, { field: "waitsForPull" })
    }
  }

  // A person decides something else: that is what ends their hold.
  if (input.source === "human" && input.by) {
    await endHold(db, { issueId: issue.id, by: input.by, now })
  }

  // Its own question only where its own suggestion stands.
  const given = options.card?.ask
  const own =
    given && recommended && actionOf(recommended) === given.recommended.action
  const ask =
    recommended &&
    cardOf({
      asks: false,
      draft: own && !held ? given : {},
      decision: recommended,
      reasoning: decision.reasoning,
      reviewed: Boolean(input.reviewRunId),
      summary: given?.summary ?? options.card?.summary ?? issue.publicSummary,
    })
  let verdict = await db.verdict.create({
    data: {
      issueId: issue.id,
      reviewRunId: input.reviewRunId ?? null,
      source: input.source,
      kind: decision.kind,
      repoId: decision.kind === "fix" ? decision.repoId : null,
      delivery,
      deliveryByRules,
      reads:
        decision.kind === "fix" && settled.reads.length > 0
          ? settled.reads
          : undefined,
      tools: decision.kind === "fix" ? decision.tools : undefined,
      closeReason: decision.kind === "close" ? decision.reason : null,
      duplicateOfId: decision.kind === "duplicate" ? target?.id : null,
      ...(decision.kind === "hold"
        ? {
            waitsForId: waits?.issue?.id,
            waitsForPull: waits?.pull?.number,
            waitsForRepoId: waits?.pull?.repo.id,
          }
        : {}),
      question: decision.kind === "ask" ? decision.question : null,
      reasoning: decision.reasoning,
      recommended,
      ask: ask ?? undefined,
      state: decision.kind === "human_review" ? "awaiting_review" : "executed",
      trustedRequesterId: trusted?.requester.entryId ?? null,
      trustedName: trusted?.requester.name ?? null,
      reviewerSaid: trusted?.reviewerSaid ?? null,
      decidedById: input.by?.userId ?? null,
      decidedAt: input.by ? now : null,
      createdAt: now,
    },
  })

  if (decision.kind === "fix") {
    const queued = await queueFixRun(db, {
      issueId: issue.id,
      repoId: decision.repoId,
      verdictId: verdict.id,
      mustBeTrusted: trusted !== null,
      triage: input.triage,
      by: input.by?.name,
      goOn: input.source === "human",
    })
    if (!queued.ok) {
      await db.verdict.delete({ where: { id: verdict.id } })
      return queued
    }
  }

  await db.verdict.updateMany({
    where: {
      issueId: issue.id,
      state: "awaiting_review",
      id: { not: verdict.id },
    },
    data: { state: "replaced" },
  })

  const closing = STATUS_AFTER[decision.kind] === "closed"
  let status = STATUS_AFTER[decision.kind]
  if (closing) await endRuns(db, issue.id, now)
  else if (waits && live) {
    // The fixer keeps its session, its branch and its pull request meanwhile.
    if (await holdRunFor(db, live, waits, now, input.by?.name)) {
      status = "fix_running"
    }
  } else if (decision.kind !== "ask" || !issue.fixerSince) {
    // Decided otherwise: an answer has its run back in the queue by now. What
    // the fixer has the reporter asked, it goes on with itself.
    await endPaused(db, { issueId: issue.id }, now)
  }

  // First, so that no failure leaves both closed.
  if (decision.kind === "duplicate" && target && reopens) {
    await reopenWith(db, { issue, target, by: input.by, now })
  }

  await db.issue.update({
    where: { id: issue.id },
    data: {
      status,
      lastReviewedAt: now,
      ...(input.triage
        ? {
            ...reviewedRating(issue, input.triage),
            testable: input.triage.testable ?? false,
          }
        : {}),
      ...(closing
        ? {
            closedAt: now,
            heldAt: null,
            heldById: null,
            heldByName: null,
            closeReason:
              decision.kind === "close" ? decision.reason : "duplicate",
          }
        : {}),
      ...(decision.kind === "duplicate"
        ? { duplicateOfId: target?.id, maybeDuplicateOfId: null }
        : {}),
    },
  })

  await db.activityEntry.create({
    data: {
      issueId: issue.id,
      type: input.source === "ai" ? "ai_review" : "status",
      authorId: input.by?.userId ?? null,
      authorName: input.by?.name ?? null,
      body: [
        decisionLabel({
          kind: decision.kind,
          repo: repoName,
          duplicateOf: target?.number,
          reopens,
          waitsFor: waits?.issue?.number,
          waitsForPull: waits?.pull && {
            repo: shortRepo(waits.pull.repo.fullName),
            number: waits.pull.number,
          },
          closeReason: verdict.closeReason,
          delivery,
          byRules: deliveryByRules,
        }),
        trusted
          ? trustActivity.verdict(trusted.requester.name, trusted.reviewerSaid)
          : null,
      ]
        .filter(Boolean)
        .join(" · "),
      verdictId: verdict.id,
      createdAt: now,
    },
  })

  const tell = (
    kind: "question" | "closed" | "fixed" | "fix_started",
    body: string,
  ) =>
    notifyWatchers(db, {
      issueId: issue.id,
      kind,
      body,
      verdictId: verdict.id,
    })

  switch (decision.kind) {
    case "ask":
      await tell("question", decision.question)
      break
    case "close":
      if (input.source === "human") await dropUnfiled(db, issue.id, now)
      if (decision.reason === "spam") await countSpam(db, issue.id)
      await tell(
        decision.reason === "fixed" ? "fixed" : "closed",
        NOTICES.closed[decision.reason],
      )
      break
    case "duplicate":
      if (target && target.appId === issue.appId) {
        await moveWatchers(db, issue, target, verdict.id)
      }
      break
    case "fix":
      await tell("fix_started", NOTICES.fixStarted)
      break
    case "hold":
    case "human_review":
      break
  }

  if (decision.kind === "human_review" && !ask) await giveCard(db, verdict.id)
  verdict = await db.verdict.findUniqueOrThrow({ where: { id: verdict.id } })
  return ok({ verdict })
}

/** The single place a verdict takes effect, for the AI and for people. */
export async function applyDecision(
  db: Db,
  input: ApplyDecisionInput,
  options: ApplyOptions = {},
): Promise<Result<AppliedDecision>> {
  return withIssueLock(input.issueId, () => apply(db, input, options))
}

/** recommendationId of a waiting verdict, as things stand now. */
export async function currentId(db: Db, verdict: Verdict): Promise<string> {
  const recommended = readRecommended(verdict.recommended)
  const repo =
    recommended?.kind === "fix"
      ? await db.repo.findFirst({
          where: {
            id: recommended.repoId,
            fixingEnabled: true,
            connection: { provider: "github" },
          },
        })
      : null
  return recommendationId(verdict.id, recommended, repo)
}

/**
 * A person agrees with the recommendation: it runs as if it had been decided.
 * Approving twice does nothing the second time.
 */
export async function approveReview(
  db: Db,
  input: {
    issueId: string
    by: Decider
    /** How a suggested fix should land, if not as suggested. */
    delivery?: Delivery
    /** What a suggested fix reads, by name, if not as suggested. */
    reads?: string[]
    /** recommendationId of what they saw. Another one now: nothing is done. */
    seen?: string
    now?: Date
  },
): Promise<
  Result<{ already: boolean; changed?: { recommendation: string | null } }>
> {
  return withIssueLock(input.issueId, async () => {
    const now = input.now ?? new Date()
    const latest = await db.verdict.findMany({
      where: { issueId: input.issueId, state: { not: "replaced" } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 2,
    })
    const awaiting = latest.find((row) => row.state === "awaiting_review")
    if (input.seen) {
      const now = awaiting ? await currentId(db, awaiting) : null
      const mine = latest.some(
        (row) => row.state === "approved" && row.id === verdictOf(input.seen!),
      )
      if (now !== input.seen && !(now === null && mine)) {
        return ok({ already: false, changed: { recommendation: now } })
      }
    }
    if (!awaiting) {
      return latest.some((row) => row.state === "approved")
        ? ok({ already: true })
        : fail("CONFLICT", "Nothing waits for your decision here.")
    }
    let recommended = readRecommended(awaiting.recommended)
    if (!recommended) {
      return fail("CONFLICT", "There is no suggestion. Decide yourself.")
    }
    if (recommended.kind === "hold" && !isBareHold(recommended)) {
      const issue = await db.issue.findUniqueOrThrow({
        where: { id: input.issueId },
      })
      const waits = await holdTarget(db, issue, recommended)
      if (!waits.ok && waits.code !== "INVALID") return waits
      // Done since it was suggested: the next review looks at it.
      if (!waits.ok) recommended = { kind: "hold" }
    }
    if (isBareHold(recommended)) {
      // What it asks stands behind the hold, for when that ends.
      const { issueId, by } = input
      const held = await hold(db, { issueId, by, now })
      return held.ok ? ok({ already: held.already }) : held
    }
    await db.verdict.update({
      where: { id: awaiting.id },
      data: { state: "approved", decidedById: input.by.userId, decidedAt: now },
    })
    const applied = await apply(
      db,
      {
        issueId: input.issueId,
        decision: {
          ...recommended,
          ...(recommended.kind === "fix" && input.delivery
            ? { delivery: input.delivery }
            : {}),
          ...(recommended.kind === "fix"
            ? {
                reads: input.reads
                  ? input.reads.map(
                      (repo) =>
                        recommended.reads?.find((read) =>
                          sameRepo(read.repo, repo),
                        ) ?? { repo },
                    )
                  : (recommended.reads ?? []),
              }
            : {}),
          reasoning: awaiting.reasoning,
        },
        source: "human",
        by: input.by,
        now,
      },
      {},
    )
    if (!applied.ok) {
      await db.verdict.update({
        where: { id: awaiting.id },
        data: { state: "awaiting_review", decidedById: null, decidedAt: null },
      })
      return applied
    }
    return ok({ already: false })
  })
}
