import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type {
  QueuedFix,
  QueueFixInput,
  Triage,
} from "@/lib/core/contracts/seams"
import { nextFixRunNumber } from "@/lib/core/counters"
import { reviewedRating } from "@/lib/core/issues/triage"
import { kaidoJobs } from "@/lib/core/jobs"
import { usedBy } from "@/lib/core/repos/links"
import { readsAdded } from "@/lib/core/repos/reads"
import { lastFix } from "@/lib/core/review/try-again"
import { trustedReports } from "@/lib/core/trust/evaluate"
import type { Db } from "@/lib/db"
import type {
  FixRun,
  Issue,
  Prisma,
  Repo,
  Verdict,
  VerdictSource,
} from "@/lib/generated/prisma/client"
import { ABANDON, REPRODUCE, RESUME, WAIT } from "@/lib/strings/fix"
import { FINDING } from "@/lib/strings/findings"
import { FIXERS } from "@/lib/strings/fixers"
import { READS } from "@/lib/strings/reads"
import { STATE_ERRORS, TRY_AGAIN } from "@/lib/strings/state"
import { trustActivity } from "@/lib/strings/trust"

import { cancelAsks } from "./access-open"
import { unanswered, waitingRun } from "./abandon"
import { landing } from "./delivery"
import { takenElsewhere } from "./choose"
import { emptyOf, failedAt } from "./elsewhere"
import { fixerIdOf } from "./fixer"
import { nameOf } from "./findings"
import { handedOver } from "./handover"
import { comesAfter } from "./issue-wait"
import { endSession } from "./left-session"
import { goesOnWithFix, liveRun, waits } from "./live"
import { latestTest } from "./reproduce"
import { archiveSession, endPaused } from "./settle"
import { ACTIVE_STATES, CI, CLOSED_UNMERGED, NOT_WAITING } from "./states"
import { move, type TimelineFacts } from "./store"

/** `ciState` of a run a person got for something its session can repair. */
const REPAIRABLE: string[] = [
  CI.failed,
  CI.failedInBatch,
  CI.timedOut,
  CI.turn,
  CI.conflicts,
]

class NoLongerTrusted extends Error {}

/** Asks for the repository's queue to be looked at. */
export async function wakeRepo(db: Db, repoId: string, reason: string) {
  await kaidoJobs(db).enqueue({ scope: repoId, source: "fix", reason })
}

/**
 * A run that waits goes on in its own session: one that asked (`waitingRun`),
 * or one whose pull request is open and has something new to do. It takes its
 * turn in the repository's queue, and then the session gets every comment it has
 * not had. `event` says why it goes on. What was handed to a person stays with
 * one, and Kaido does not merge it any more, unless only its checks or a
 * conflict stood in the way: then it is still to be merged once they are solved.
 */
export async function resumeRun(
  db: Db,
  run: FixRun,
  event: string,
  now: Date,
  change: Pick<
    Prisma.FixRunUncheckedUpdateManyInput,
    | "verdictId"
    | "strategy"
    | "deliveryByRules"
    | "reads"
    | "sessionId"
    | "sessionUrl"
    | "attempts"
    | "headSha"
    | "ciState"
    | "failureKey"
    | "failedFixers"
  > = {},
  detail?: string,
  facts?: TimelineFacts,
): Promise<FixRun | null> {
  const handed = run.state === "pr_for_human"
  const stillMerges = REPAIRABLE.includes(run.ciState ?? "")
  const queued = await move(
    db,
    run,
    {
      ...change,
      protectedFiles: [],
      protectedWhy: null,
      ...(handed && !stillMerges
        ? { strategy: "pr", deliveryByRules: false }
        : {}),
      state: "queued",
      waitingForIssueId: null,
      waitingForPull: null,
      waitingForTools: false,
      abandonReason: null,
      outcome: null,
      error: null,
      limitedAt: null,
      blockedOn: null,
      finishedAt: null,
    },
    now,
    event,
    detail,
    facts,
  )
  if (queued && handed) {
    await db.issue.updateMany({
      where: { id: run.issueId, status: "open" },
      data: { status: "fix_running" },
    })
  }
  if (queued) await wakeRepo(db, run.repoId, `fix run ${run.number} goes on`)
  return queued
}

/**
 * Whether a fix run reproduces first: red/green is on and the bug can be
 * tested. A person who says fix after that failed is not sent round again,
 * and the run gets the notes. Decided here, from the review in hand, so it
 * holds however soon the run starts.
 */
async function firstStep(
  db: Db,
  issue: Issue,
  repo: Repo,
  triage: Triage | undefined,
  decidedBy: VerdictSource | undefined,
) {
  const plain = { step: "fix" as const, testResult: null, testNote: null }
  const rating = triage ? reviewedRating(issue, triage) : issue
  const testable = triage ? triage.testable : issue.testable
  if (!repo.redGreen || rating.kind !== "bug" || !testable) return plain
  if (decidedBy === "human") {
    const tried = await latestTest(db, issue.id, repo.id)
    if (tried?.testResult === "not_reproduced") {
      return {
        step: "fix" as const,
        testResult: tried.testResult,
        testNote: tried.testNote,
      }
    }
  }
  // A pushed test shows the hole to others before there is a fix.
  return issue.confidential ? plain : { ...plain, step: "reproduce" as const }
}

/** Fix on a run that waits: for a person's merge, or for something else. */
async function goOnWaiting(
  db: Db,
  run: FixRun,
  verdict: Verdict | null,
  by: string | undefined,
  now: Date,
): Promise<Result<QueuedFix>> {
  if (run.state === "queued") {
    if (!waits(run)) return ok({ fixRun: run })
    const started = await move(
      db,
      run,
      { ...NOT_WAITING },
      now,
      WAIT.startedBy(by ?? "Kaido"),
    )
    if (started && run.waitingForTools) {
      await cancelAsks(db, run.id, now)
    }
    await wakeRepo(db, run.repoId, "started by a person")
    return ok({ fixRun: started ?? run })
  }
  if (!goesOnWithFix(run) || !run.sessionId) return ok({ fixRun: run })
  if (readsAdded(run.reads, verdict?.reads) && run.prNumber) {
    return fail("CONFLICT", READS.pullOpen)
  }
  const resumed = await resumeRun(db, run, TRY_AGAIN.goesOn(by), now, {
    ...(verdict ? { verdictId: verdict.id } : {}),
  })
  return ok({ fixRun: resumed ?? run })
}

/** Whether there is something of it to go on with. */
const canGoOn = (run: FixRun): boolean =>
  ["failed", "cancelled", "branch_only"].includes(run.state) &&
  run.step === "fix" &&
  run.outcome !== CLOSED_UNMERGED &&
  (run.sessionId !== null || run.prNumber !== null || run.branch !== null)

/**
 * A run that failed or was stopped goes on in its own session, with its branch
 * and its pull request. One that only pushed a branch opens the pull request.
 */
async function tryAgain(
  db: Db,
  run: FixRun,
  repo: Repo,
  verdict: Verdict | null,
  by: string | undefined,
  now: Date,
  named: string | null,
): Promise<Result<{ fixRun: FixRun | null }>> {
  const event = TRY_AGAIN.goesOn(by)
  const at = fixerIdOf(run)
  if (named && named !== at && run.prNumber) {
    return fail("CONFLICT", FIXERS.pullStays, { field: "provider" })
  }
  const last = failedAt(run)
  // Its session has what it knows, so it goes on there, unless a person wants
  // it elsewhere or it only ended with nothing and another one can take it.
  const moves =
    !run.prNumber &&
    (named
      ? named !== at
      : run.state === "failed" &&
        run.sessionId !== null &&
        emptyOf(run).some(({ provider }) => provider === at) &&
        (await takenElsewhere(db, { fix: run }, { id: at, spent: [] }, now)))
  const more = readsAdded(run.reads, verdict?.reads)
  if (more && run.prNumber) return fail("CONFLICT", READS.pullOpen)
  const verdictId = verdict ? { verdictId: verdict.id } : {}
  if (run.state === "branch_only" && run.branch) {
    const opens = await move(
      db,
      run,
      {
        ...verdictId,
        state: "branch_pushed",
        strategy: "pr",
        deliveryByRules: false,
        outcome: null,
        finishedAt: null,
      },
      now,
      event,
    )
    if (opens) await wakeRepo(db, run.repoId, "opens its pull request")
    return ok({ fixRun: opens })
  }
  const picked = verdict?.delivery ?? run.strategy
  const lands = picked === "branch_only" ? picked : landing(repo, picked)
  const resumed = await resumeRun(
    db,
    run,
    event,
    now,
    {
      ...verdictId,
      attempts: 0,
      // Too old, gone or never there: it starts anew, from its branch.
      ...(more ? { reads: verdict!.reads! } : {}),
      ...(more || moves ? { sessionId: null, sessionUrl: null } : {}),
      ...(named ? { failedFixers: [] } : {}),
      ...(run.prNumber
        ? {}
        : {
            strategy: lands,
            deliveryByRules: lands === picked && run.deliveryByRules,
          }),
    },
    undefined,
    { again: { provider: named, last } },
  )
  // Nobody watches the old one any more, and it may still be at work.
  if (resumed && (more || moves)) await endSession(db, run, now)
  return ok({ fixRun: resumed })
}

/**
 * Adds a run to a repository's queue. An issue has one run at a time: one that
 * is not over is given back, or goes on (`goOn`).
 */
export async function queueFixRun(
  db: Db,
  input: QueueFixInput,
): Promise<Result<QueuedFix>> {
  const issue = await db.issue.findUnique({ where: { id: input.issueId } })
  const repo = await db.repo.findFirst({
    where: { id: input.repoId, ...usedBy(issue?.appId ?? "") },
    include: { connection: { select: { provider: true } } },
  })
  // An issue whose app is not chosen has no repository to be fixed in yet.
  if (!issue || issue.appUndecided || !repo) {
    return fail("NOT_FOUND", "That issue or repository does not exist.")
  }
  if (repo.connection.provider !== "github") {
    return fail("INVALID", "Fixing needs a GitHub repository.")
  }
  if (!repo.fixingEnabled) {
    return fail("INVALID", `Fixing is off for ${repo.fullName}.`)
  }
  const reproduceOnly = input.reproduceOnly ?? false
  if (reproduceOnly && issue.confidential) {
    return fail("CONFLICT", REPRODUCE.confidential)
  }
  // A fix does not wait on a run that only reproduces: it queues behind it.
  // A request to reproduce gets back any run under way.
  const existing = reproduceOnly
    ? await db.fixRun.findFirst({
        where: {
          issueId: issue.id,
          repoId: repo.id,
          state: { in: ACTIVE_STATES },
        },
      })
    : await liveRun(db, issue.id)

  // What the verdict picked, held against the settings as they are now.
  const verdict = input.verdictId
    ? await db.verdict.findFirst({
        where: {
          id: input.verdictId,
          issueId: issue.id,
          repoId: repo.id,
          kind: "fix",
        },
      })
    : null
  const now = new Date()
  let again = input.again
  if (existing && again?.provider) return fail("CONFLICT", FIXERS.underWay)
  if (existing && existing.state !== "paused") {
    if (existing.repoId === repo.id) {
      const goesOn =
        input.goOn && !reproduceOnly
          ? await goOnWaiting(db, existing, verdict, input.by, now)
          : ok({ fixRun: existing })
      return goesOn
    }
    // One run for an issue: what is not under way yet makes room.
    if (existing.state !== "queued" || existing.prNumber !== null) {
      return fail("CONFLICT", STATE_ERRORS.otherRepository(existing))
    }
    await move(
      db,
      existing,
      { state: "cancelled", outcome: RESUME.ended },
      now,
      RESUME.ended,
    )
    await archiveSession(db, existing)
  }
  const asking = reproduceOnly ? null : await waitingRun(db, issue.id)
  const paused = asking?.repoId === repo.id ? asking : null
  if (paused && verdict?.source !== "ai") {
    // A person says fix with the question in front of them: that is an answer.
    const named = verdict?.delivery ?? paused.strategy
    const lands = named === "branch_only" ? named : landing(repo, named)
    // A running session cannot be given a repository without asking the owner
    // again, so a new one starts, from the question, the answer and the branch
    // pushed so far.
    const more = readsAdded(paused.reads, verdict?.reads)
    if (more && paused.prNumber) return fail("CONFLICT", READS.pullOpen)
    const resumed = await resumeRun(
      db,
      paused,
      RESUME.answered(input.by),
      now,
      {
        ...(verdict ? { verdictId: verdict.id } : {}),
        ...(more
          ? {
              reads: verdict!.reads!,
              sessionId: null,
              sessionUrl: null,
              attempts: 0,
            }
          : {}),
        // Where its pull request goes is settled.
        ...(paused.prNumber
          ? {}
          : {
              strategy: lands,
              deliveryByRules:
                lands === named &&
                (verdict?.delivery
                  ? verdict.deliveryByRules
                  : paused.deliveryByRules),
            }),
      },
    )
    if (resumed && more) await archiveSession(db, paused)
    if (resumed) return ok({ fixRun: resumed })
  }
  if (input.goOn && !reproduceOnly && !paused) {
    const last = await lastFix(db, issue.id)
    if (last?.repoId === repo.id && canGoOn(last)) {
      const tried = await tryAgain(
        db,
        last,
        repo,
        verdict,
        input.by,
        now,
        again?.provider ?? null,
      )
      if (!tried.ok || tried.fixRun) return tried as Result<QueuedFix>
    }
    // A new run, which knows where the one before it failed.
    if (last?.repoId === repo.id && last.state === "failed") {
      again ??= { provider: null, last: failedAt(last) }
    }
  }
  const picked = verdict?.delivery === "branch_only" ? null : verdict?.delivery
  const strategy = landing(repo, picked)
  // What the fixer asked is then its own to decide: a person sees that before
  // it is merged, unless one said fix with the question in front of them.
  const undecided =
    !reproduceOnly &&
    strategy === "merge_dev" &&
    verdict?.source !== "human" &&
    (await unanswered(
      db,
      issue.id,
      (await handedOver(db, issue.id, repo.id))?.by,
    ))
  const deliveryByRules = Boolean(
    verdict?.deliveryByRules && picked === strategy && !undecided,
  )
  const event = deliveryByRules
    ? "Queued, delivery chosen by the rules"
    : "Queued"

  // A verdict made on trust: who it rests on now, not then.
  const trusted = Boolean(verdict?.trustedName)
  const found = trusted ? await trustedReports(db, issue) : []
  const requester = found.some((row) => row.replied) ? null : (found[0] ?? null)

  const plan = reproduceOnly
    ? { step: "reproduce" as const, testResult: null, testNote: null }
    : await firstStep(db, issue, repo, input.triage, verdict?.source)

  const first = reproduceOnly ? null : await comesAfter(db, issue.id)
  const waits = first && {
    at: now.toISOString(),
    event: FINDING.waitsNamed,
    detail: FINDING.waitsFor(await nameOf(db, first, issue.orgId)),
  }

  const create = db.$transaction(async (tx) => {
    const number = await nextFixRunNumber(tx, issue.orgId)
    if (input.mustBeTrusted && trusted && !requester) {
      throw new NoLongerTrusted()
    }
    // A trusted verdict queued again (a retry) after the trust went: it does
    // not merge. An approval is a new verdict, which carries the suggested "pr".
    const lapsed = trusted && !requester && strategy === "merge_dev"
    const detail = [
      requester
        ? trustActivity.runDetail(
            requester.name,
            verdict!.reviewerSaid ?? "fix",
          )
        : null,
      undecided ? ABANDON.unanswered : null,
    ]
      .filter(Boolean)
      .join(" ")
    return tx.fixRun.create({
      data: {
        orgId: issue.orgId,
        number,
        issueId: issue.id,
        repoId: repo.id,
        verdictId: input.verdictId ?? null,
        strategy: lapsed || undecided ? "pr" : strategy,
        deliveryByRules: deliveryByRules && !lapsed,
        baseBranch: repo.baseBranch,
        targetBranch: repo.targetBranch,
        reads: verdict?.reads ?? undefined,
        trustedPerson: requester?.person ?? null,
        trustedRequesterId: requester?.entryId ?? null,
        trustedName: requester?.name ?? null,
        ...plan,
        reproduceOnly,
        ...(first
          ? {
              waitingForIssueId: first.id,
              waitedForIssues: [first.id],
              waitingSince: now,
            }
          : {}),
        createdAt: now,
        timeline: [
          {
            at: now.toISOString(),
            event,
            ...(detail ? { detail } : {}),
            ...(again ? { again } : {}),
          },
          ...(waits ? [waits] : []),
        ],
      },
    })
  })
  let fixRun
  try {
    fixRun = await create
  } catch (error) {
    if (!(error instanceof NoLongerTrusted)) throw error
    return fail("CONFLICT", "The issue changed in the meantime. Look again.")
  }
  // The new run has the question in its task.
  if (paused) await endPaused(db, { id: paused.id }, now)
  await wakeRepo(db, repo.id, `fix run ${fixRun.number} queued`)
  return ok({ fixRun })
}
