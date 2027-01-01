import { NOT_OUTSIDE } from "@/lib/core/fix/waits"
import { isDeepStrictEqual } from "node:util"

import { fail, ok, type Result } from "@kaperkunde/next-kit"
import picomatch from "picomatch"

import type {
  CompareErrorCode,
  ForgeAdapter,
  ForgeCheckRun,
  ForgeFileChange,
  ForgePullRequestState,
  RepoName,
} from "@/lib/core/contracts/forge"
import { branchToLookFor, type FixerPoll } from "@/lib/core/contracts/fixer"
import { pullTalk } from "@/lib/core/chat/messages"
import { heardReply } from "@/lib/core/chat/session"
import type { AskDraft } from "@/lib/core/contracts/ask"
import { plain, readAbandon } from "@/lib/core/fix/abandon"
import { PULL_ASKS, readAsk } from "@/lib/core/fix/ask"
import { forgeFor } from "@/lib/core/forge"
import { refreshGrant } from "@/lib/core/forge/grant"
import {
  askedByCall,
  mayAskAgain,
  newAskCall,
  NOT_PUSHED,
  pushedSince,
  pushedWork,
  withAsked,
  withSaid,
  withoutCode,
} from "@/lib/core/fix/ask-call"
import { oneLine } from "@/lib/core/fix/claude-sessions"
import {
  CONFIDENTIAL_WORDS,
  confidentialPull,
  tellPullConfidential,
} from "@/lib/core/fix/confidential"
import {
  currentFailure,
  failureKey,
  type FailedCheck,
} from "@/lib/core/fix/failures"
import {
  chooseFixer,
  environmentAt,
  takenElsewhere,
  type Choice,
} from "@/lib/core/fix/choose"
import { cutBefore, endedEmpty } from "@/lib/core/fix/elsewhere"
import { endSession, stopSession } from "@/lib/core/fix/left-session"
import { readLost } from "@/lib/core/fix/lost-turn"
import {
  didNotStart,
  givenUpOn,
  MAX_ATTEMPTS,
  modelOf,
  noteModel,
  outOfTries,
} from "@/lib/core/fix/ran-on"
import { fixerById, fixerIdOf, fixerOf } from "@/lib/core/fix/fixer"
import {
  CI_SETTLE_MS,
  judgeChecks,
  NO_SESSION,
  SESSION_TIMEOUT_MS,
  UNHEARD_MS,
} from "@/lib/core/fix/machine"
import {
  endedOnLimit,
  onlyRecorded,
  limitInError,
  recordedLimit,
  saysLimit,
  wentOnAlone,
} from "@/lib/core/fix/limit"
import { readNote } from "@/lib/core/fix/note"
import {
  afterLook,
  onGithub,
  outsideRules,
  readOutside,
  startWait,
  wokenFor,
  type Seen,
} from "@/lib/core/fix/outside"
import {
  allQueued,
  checkTime,
  latest,
  MAX_QUEUE_MS,
  pullWaitsForMachine,
} from "@/lib/core/fix/free-machine"
import {
  isUnderWay,
  onlyStopped,
  RESTARTS_AT_ONCE,
  RESTARTS_MAX,
  restartsOf,
} from "@/lib/core/fix/restart"
import { isLatePull, lateUnderWay, UPDATES_MAX } from "@/lib/core/fix/late"
import { onPermission } from "@/lib/core/fix/permission"
import { keyAgain, nextKeyCall } from "@/lib/core/fix/run-key"
import { noteTurnEnd } from "@/lib/core/fix/session-reach"
import { wakeRepo } from "@/lib/core/fix/queue"
import { readQuiet, saidAfter } from "@/lib/core/fix/quiet"
import { EXTRA_BRANCH_PREFIX } from "@/lib/core/fix/task"
import { hasSessionTools } from "@/lib/core/fix/session-tools"
import { eventAt, timelineOf } from "@/lib/core/fix/store"
import {
  confirmLimit,
  noteLimit,
  noteRefusal,
  PROOF_MS,
  sessionWorks,
  type MetLimit,
} from "@/lib/core/fix/usage"
import { pullRequestMerged } from "@/lib/core/fix/hooks"
import { onlyHeld, saidByBot } from "@/lib/core/forge/bots"
import {
  apart,
  issueToWaitFor,
  keepFindings,
  MAX_ISSUE_WAIT_MS,
  nameOf,
  standingOf,
  toldLine,
} from "@/lib/core/fix/findings"
import { isWorkflow, readProtectedWhy } from "@/lib/core/fix/protected"
import {
  judgeScripts,
  judgeWorkflowChange,
  type Judged,
} from "@/lib/core/fix/workflow-judge"
import { isAttached, readsForPull } from "@/lib/core/repos/reads"
import {
  entryOf,
  forgetVerdict,
  joinLine,
  ownChecks,
  verdictOn,
} from "@/lib/core/batches/line"
import type { Db } from "@/lib/db"
import { BATCH } from "@/lib/strings/batches"
import {
  Prisma,
  type Message,
  type PullRun,
  type PullRunState,
  type PullVerdict,
  type Repo,
} from "@/lib/generated/prisma/client"
import {
  CHECKS,
  LEFT,
  LIMIT,
  MACHINE,
  OUTSIDE,
  PERMISSION,
  RESUME,
  WORKFLOW_JUDGE,
} from "@/lib/strings/fix"
import { FINDING } from "@/lib/strings/findings"
import { pullIsHeld } from "@/lib/core/fix/pause-held"
import { FIXERS } from "@/lib/strings/fixers"
import { READS } from "@/lib/strings/reads"
import { PROTECTED_WORKFLOWS } from "@/lib/strings/trust"
import {
  CLOSE,
  HOLD,
  JUDGE,
  OPINION,
  PULL_ASK,
  PULL_RUN,
  PULLS,
  UPDATE,
} from "@/lib/strings/pulls"

import { oldEnoughAt } from "./age"
import { queueAgain } from "./ask-fix"
import { onlyOurs } from "./authors"
import { sharedHead } from "./care"
import { fixClaim } from "./claims"
import { closeByItself, leftToPerson, showClosed } from "./close"
import {
  failuresOf,
  inWords,
  onlyClash,
  sameAsLast,
  startOver,
  untried,
  usualChecks,
  whatFails,
  withFailure,
  withSolved,
  withTry,
  type PullFailure,
} from "./failures"
import {
  isCi,
  isWorkflowFile,
  stuckOf,
  type Stuck,
  type StuckInput,
} from "./block"
import { readHold } from "./hold"
import { changed, look } from "./look"
import { markPullsStale } from "./read"
import { ownFixRun, readVerdict, staysWith, type Said } from "./judge"
import { changedOtherwise, onBothSides, readRebase, sameTitle } from "./rebase"
import { goneChecks } from "./renamed-checks"
import { onlyReleases } from "./release"
import { FROM_THE_START } from "./restart"
import { appRules, ruleFor } from "./rule"
import { sparedSession } from "./spare"
import { acceptWait, ruleKey } from "./wait"
import { archive } from "./stop"
import {
  activeKey,
  isOver,
  isStuck,
  movePull,
  restsUntil,
  waitsForTurn,
  waitsOutside,
} from "./store"
import {
  leaveUnheard,
  markHeard,
  tellUnheard,
  unheardOf,
  unheardWords,
} from "./unheard"
import {
  buildPullTask,
  readClose,
  readHoldUntil,
  readIgnore,
  readLeft,
  readStep,
} from "./task"
import { isUpdate } from "./update"
import { holdUpdate, runsOnUpdate } from "./updates"

/**
 * One step of one run on an open pull request. The session commits on a branch
 * of its own; Kaido looks at what it did and then fast-forwards the pull
 * request's branch to it, so nothing reaches that branch unchecked, nothing is
 * rewritten, and a push by anybody else in between is seen.
 */

const MINUTE = 60_000
/** How long the forge may keep refusing a step. */
const FORGE_TIMEOUT_MS = 60 * MINUTE
const FORGE_WAIT = "Waiting for the forge"
const COMMITS_ADDED = "Commits added"

/**
 * By when all that was added to the pull request was there. Kaido bringing the
 * base branch in adds nothing, else a wait for an age would never end.
 */
function changedAt(run: PullRun): Date {
  const last = timelineOf(run).findLast(
    ({ event, added }) => event === COMMITS_ADDED || added,
  )
  return last ? new Date(last.at) : run.createdAt
}
/** How often a merge is tried that the forge refuses again and again. */
const REFUSED_EVERY_MS = 60 * MINUTE
/** Once one check failed: how long the others may take to show theirs too. */
const ALL_CHECKS_MS = 15 * MINUTE
type Linked = { forge: ForgeAdapter; repo: RepoName }

/**
 * Whether its change is still the one it began with: nothing was added since,
 * or only Kaido's own commits without changes (`rerunChecks`).
 */
function isAsItBegan(run: PullRun): boolean {
  let head = run.startSha
  for (const { restarted } of timelineOf(run)) {
    if (restarted?.from === head) head = restarted.to
  }
  return head === run.headSha
}

/** The press was "fix, then merge", and nothing was fixed so far. */
const isUnfixed = (run: PullRun) => run.toFix !== null && isAsItBegan(run)

/** A person asked for a change in the chat (./ask-fix). No merge goes with it. */
const askedInChat = (run: PullRun) =>
  run.toFix !== null && run.trigger === "button" && !run.merge

/** What a person is asked where the fixer says to ignore a version. */
const IGNORES: AskDraft = {
  question: PULL_ASK.question.ignore,
  recommended: { action: "close_pull_request" },
  options: [{ action: "fix" }],
}

const DAY = 24 * 60 * MINUTE

/**
 * Whether what fails goes back to the fixer. After a press all of it does, if
 * the person was told so. Conflicts alone always do: the yes to the merge, by
 * a person or by the team's rule, holds with them too.
 */
const goesBack = (
  run: PullRun,
  pr: ForgePullRequestState,
  repo: Repo,
  failing: ForgeCheckRun[],
): boolean =>
  run.merge &&
  repo.fixingEnabled &&
  pr.ownBranch &&
  ((run.mergeBy !== null && run.mayFix) ||
    (pr.mergeable === false && failing.length === 0))

/** The run is over. */
async function end(
  db: Db,
  run: PullRun,
  now: Date,
  state: PullRunState,
  said: string,
  extra: {
    note?: string | null
    detail?: string
    missingChecks?: string[]
    verdict?: PullVerdict
    reason?: string
    waitsUntil?: Date | null
    ruleKey?: string | null
    closeWhy?: string
    waitingForIssueId?: string
    ask?: AskDraft
  } = {},
): Promise<PullRun | null> {
  // Somebody waits for a merge: say that there was none.
  const outcome =
    run.merge && state !== "merged" ? PULL_RUN.notMerged(said) : said
  const done = await movePull(
    db,
    run,
    {
      state,
      outcome,
      blockedOn: null,
      error: null,
      ...(extra.note === undefined ? {} : { note: extra.note }),
      missingChecks: extra.missingChecks,
      verdict: extra.verdict,
      reason: extra.reason,
      waitsUntil: extra.waitsUntil,
      ruleKey: extra.ruleKey,
      closeWhy: extra.closeWhy,
      ask: extra.ask ?? Prisma.DbNull,
      waitingForIssueId: extra.waitingForIssueId ?? null,
    },
    now,
    PULL_RUN.state[state],
    extra.detail ?? outcome,
  )
  if (done) {
    await archive(db, done)
    await leaveUnheard(db, done, now)
    await wakeRepo(db, done.repoId, "pull request run over")
  }
  return done
}

/**
 * The merge is still wanted, but only a person can get it on. The run waits in
 * `checking`: it merges once it is green, whoever got it there.
 */
async function needsPerson(
  db: Db,
  run: PullRun,
  now: Date,
  why: string,
  extra: {
    failures?: PullFailure[]
    note?: string | null
    waitingForIssueId?: string
    ask?: AskDraft
    /** What kind of reason: the code, where nothing says else. */
    stuck?: StuckInput
  } = {},
): Promise<void> {
  const waits = await movePull(
    db,
    run,
    {
      ...extra,
      stuck: extra.stuck ?? { code: "code" },
      // An earlier stop asked something else.
      ask: extra.ask ?? Prisma.DbNull,
      state: "checking",
      blockedOn: why,
      checkingAt: now,
      limitedAt: null,
      error: null,
      ...NOT_OUTSIDE,
    },
    now,
    extra.waitingForIssueId ? FINDING.waits : PULL_RUN.needsYou,
    why,
  )
  if (waits) {
    await archive(db, waits)
    await wakeRepo(db, waits.repoId, "pull request session over")
  }
}

/** Certain at once: neither another try nor the fixer gives the App more. */
async function needsPermission(
  db: Db,
  run: PullRun,
  now: Date,
  why: string,
  {
    files,
    push,
    update,
    ...extra
  }: Pick<StuckInput, "files" | "push" | "update"> & {
    failures?: PullFailure[]
    note?: string | null
  },
): Promise<void> {
  const { connectionId } = await db.repo.findUniqueOrThrow({
    where: { id: run.repoId },
    select: { connectionId: true },
  })
  // For the card: where a person gives it. Without an answer it has no links.
  await refreshGrant(db, connectionId, now)
  await needsPerson(db, run, now, why, {
    ...extra,
    stuck: { code: "permission", files, push, update },
  })
}

/** Something failed: what to keep of it, or null where a person is due. */
async function failed(
  db: Db,
  run: PullRun,
  now: Date,
  kind: PullFailure["kind"],
  checks: FailedCheck[],
  stuck?: StuckInput,
): Promise<PullFailure[] | null> {
  const { failures, goOn, tooMany } = withFailure(run, kind, checks)
  if (goOn) return failures
  const why = inWords(checks)
  const said = !tooMany
    ? PULL_RUN.sameTwice(why)
    : kind === "forge"
      ? PULL_RUN.refusedOften(why)
      : PULL_RUN.tooOften(why)
  await needsPerson(db, run, now, said, { failures, stuck })
  return null
}

/** The session came to nothing. A merge that was asked for tries another. */
async function sessionFailed(db: Db, run: PullRun, now: Date, why: string) {
  if (!run.merge) return end(db, run, now, "failed", why)
  const failures = await failed(db, run, now, "session", [
    { name: PULL_RUN.session, url: null, step: null, error: why },
  ])
  if (!failures) return
  const again = await movePull(
    db,
    run,
    { ...FROM_THE_START, failures },
    now,
    PULL_RUN.goneSession,
    why,
  )
  if (again) await endSession(db, run, now)
}

/**
 * The session did not end by itself: its provider lost it, or it ran too long.
 * It is stopped, and the run's other try goes on from what it pushed, at
 * another provider where there is one. `onlyElsewhere`: and not without.
 */
async function cutShort(
  db: Db,
  run: PullRun,
  now: Date,
  why: string,
  {
    poll,
    said,
    onlyElsewhere = false,
  }: { poll?: FixerPoll; said?: string; onlyElsewhere?: boolean } = {},
) {
  const elsewhere = await takenElsewhere(
    db,
    { pull: run },
    { id: fixerIdOf(run), spent: [] },
    now,
  )
  if (run.attempts >= MAX_ATTEMPTS || (onlyElsewhere && !elsewhere)) {
    await sessionFailed(db, run, now, why)
    await endSession(db, run, now)
    return
  }
  const work = poll ? await pushedMore(db, run, poll, "any", true) : NOT_PUSHED
  const branch =
    work.ok && work.pushed && poll ? (branchToLookFor(poll) ?? null) : null
  const again = await movePull(
    db,
    run,
    {
      state: "starting",
      sessionId: null,
      sessionUrl: null,
      limitedAt: null,
      heardAt: null,
      blockedOn: null,
      error: why,
    },
    now,
    elsewhere ? FIXERS.goesElsewhere : PULL_RUN.goneSession,
    why,
    {
      ended: { ...endedEmpty({ ...run, step: "fix" }, said), cut: { branch } },
    },
  )
  if (again) await endSession(db, run, now)
}

/** The forge would not answer: wait, and in the end give up. */
async function forgeTrouble(db: Db, run: PullRun, now: Date, message: string) {
  const since =
    // Without an error the last look went well.
    run.error !== null && timelineOf(run).at(-1)?.event === FORGE_WAIT
      ? eventAt(run, FORGE_WAIT)
      : null
  if (since && now.getTime() - since.getTime() > FORGE_TIMEOUT_MS) {
    await end(db, run, now, "failed", message)
    return
  }
  await movePull(
    db,
    run,
    { error: message },
    now,
    since ? undefined : FORGE_WAIT,
    message,
  )
}

/** It answered, and there is nothing else to do for now. */
async function forgeAnswered(db: Db, run: PullRun, now: Date) {
  if (run.error !== null && timelineOf(run).at(-1)?.event === FORGE_WAIT) {
    await movePull(db, run, { error: null }, now)
  }
}

/** Its checks, and those that failed: on its commit, or on its batch's. */
async function failingOn(db: Db, linked: Linked, run: PullRun) {
  const checks = await linked.forge.getChecks(linked.repo, run.headSha)
  if (!checks.ok) return checks
  const repo = await db.repo.findUniqueOrThrow({
    where: { id: run.repoId },
    select: { batching: true, slowChecks: true },
  })
  const { runs, skipped } = ownChecks(repo, checks.runs)
  const entry = await entryOf(db, run.repoId, run.prNumber)
  const batch = verdictOn(entry, run.headSha)
  return {
    ok: true as const,
    runs,
    /** Not one has started on its commit. */
    none: checks.runs.length === 0,
    skipped,
    failing: [
      ...runs.filter(
        (check) =>
          check.state === "failed" ||
          // A session that waits for checks runs a cancelled one again itself.
          (check.stopped && run.outsideAt !== null),
      ),
      ...batch.failed,
    ],
    batch,
    /** Until then it was ready, and only waited for a batch. */
    readyAt: entry?.headSha === run.headSha ? entry.okAt : null,
  }
}

const protectedFor = (repo: Repo) => [
  // Nothing that runs the checks is merged before a person or the model saw it.
  ...new Set([...repo.protectedPaths, PROTECTED_WORKFLOWS]),
]

/**
 * Why its files need a person who looks at this very one, or null. Changes to
 * workflows alone do only where the model finds harm in them, in a repository
 * that lets it judge them.
 */
export async function protectedIn(
  db: Db,
  repo: Repo,
  linked: Linked,
  { base, head }: { base: string; head: string },
): Promise<Result<{ why: string | null }>> {
  const diff = await linked.forge.compare(linked.repo, base, head)
  if (!diff.ok) {
    return diff.code === "TOO_LARGE"
      ? ok({ why: JUDGE.tooLarge })
      : fail(diff.code, diff.message)
  }
  const isProtected = picomatch(protectedFor(repo), { dot: true })
  const hit = diff.files.filter((file) => isProtected(file))
  if (hit.length === 0) return ok({ why: null })
  const why = JUDGE.protected(oneLine(hit.join(", ")))
  if (!repo.judgeWorkflows || !repo.mergeWorkflows || !hit.every(isCi)) {
    return ok({ why })
  }
  const change = { ...linked, base, head }
  const answer = await judgeWorkflowChange(db, repo.id, change, diff.changes)
  if (!answer.ok) return answer
  const { judged } = answer
  return ok({
    why: judged.fine ? null : `${why}. ${WORKFLOW_JUDGE.asks(judged.why)}`,
  })
}

/**
 * Why Kaido may not merge or close this one without a person, or null. Asked
 * before a session judges it and again right before the verdict is carried out,
 * whatever that verdict says.
 */
async function whyPerson(
  db: Db,
  run: PullRun,
  linked: Linked,
): Promise<Result<{ why: string | null }>> {
  const repo = await db.repo.findUniqueOrThrow({
    where: { id: run.repoId },
    include: { org: { select: { pullCare: true, pullJudge: true } } },
  })
  if (!repo.fixingEnabled) return ok({ why: PULL_RUN.fixingOff })
  if (!repo.org.pullCare || !repo.org.pullJudge) return ok({ why: JUDGE.off })
  const fix = await ownFixRun(db, repo.id, {
    number: run.prNumber,
    head: run.headRef,
  })
  if (fix) return ok({ why: JUDGE.ownFix(fix.number) })
  const listed = await linked.forge.listOpenPullRequests(linked.repo)
  if (!listed.ok) return listed
  const pull = listed.pullRequests.find((row) => row.number === run.prNumber)
  if (!pull) return ok({ why: JUDGE.unseen })
  const stays = staysWith(pull)
  if (stays) return ok({ why: stays })
  if (sharedHead(run.headRef, repo, listed)) {
    return ok({ why: PULL_RUN.shared })
  }
  const range = { base: run.baseRef, head: run.headSha }
  return protectedIn(db, repo, linked, range)
}

/** Closes what was judged out of date, unless it is a person's after all. */
async function closeJudged(
  db: Db,
  run: PullRun,
  seen: Extract<Awaited<ReturnType<typeof look>>, { ok: true }>,
  { reason, note }: Said,
  now: Date,
): Promise<void> {
  const said = { note, reason, verdict: "close" as const }
  const { linked } = seen
  const checks = await failingOn(db, linked, run)
  if (!checks.ok) return forgeTrouble(db, run, now, checks.message)
  const may = await whyPerson(db, run, linked)
  if (!may.ok) return forgeTrouble(db, run, now, may.message)
  const why =
    may.why ??
    (checks.failing.length > 0 ? JUDGE.red : null) ??
    (await leftToPerson(db, run, seen))
  if (why) {
    await end(db, run, now, "stopped", JUDGE.notClosed(why), said)
    return
  }
  // The last look before it: a stop or another write wins over it.
  const held = await movePull(db, run, {}, now)
  if (!held) return
  const closed = await linked.forge.closePullRequest(linked.repo, run.prNumber)
  if (!closed.ok) {
    if (closed.code === "UNAVAILABLE" || closed.code === "RATE_LIMITED") {
      return forgeTrouble(db, held, now, closed.message)
    }
    const refused = JUDGE.refusedClose(closed.message)
    await end(db, held, now, "stopped", refused, said)
    return
  }
  await end(db, held, now, "closed", JUDGE.closed, { ...said, detail: reason })
  await showClosed(db, run.repoId, run.prNumber, true, now)
  // It is closed either way: a comment that fails changes nothing.
  await linked.forge.commentOnIssue(linked.repo, run.prNumber, JUDGE.comment)
}

/**
 * The files that run the checks which a fix run changed between two commits of
 * the pull request, without those that only a merge of the base brought in.
 * `changes`: all that it changed itself.
 */
async function ciChanged(
  { forge, repo }: Linked,
  { base, from, to }: { base: string; from: string; to: string },
): Promise<
  Result<{ files: string[]; changes: ForgeFileChange[] }, CompareErrorCode>
> {
  const [since, after, before] = await Promise.all([
    forge.compare(repo, from, to),
    forge.compare(repo, base, to),
    forge.compare(repo, base, from),
  ])
  if (!since.ok) return since
  if (!after.ok) return after
  if (!before.ok) return before
  const own = new Set([...after.files, ...before.files])
  return ok({
    files: since.files.filter((file) => own.has(file) && isCi(file)),
    changes: (since.changes ?? []).filter(({ path }) => own.has(path)),
  })
}

/**
 * What the fixer changed that a workflow runs to publish, deploy or use
 * secrets, and that the model does not find fine, where it judges workflows.
 */
async function scriptsChanged(
  db: Db,
  repo: Repo,
  linked: Linked,
  range: { base: string; head: string },
  changes: ForgeFileChange[],
): Promise<Result<{ found: { files: string[]; why: string } | null }>> {
  return repo.judgeWorkflows && repo.mergeWorkflows
    ? judgeScripts(db, repo.id, { ...linked, ...range }, changes)
    : ok({ found: null })
}

/**
 * What a session that had only conflicts to solve changed beside them, where a
 * person pressed Merge and was not told that the fixer changes more.
 */
async function beyondConflicts(
  { forge, repo }: Linked,
  run: PullRun,
  before: Parameters<typeof changedOtherwise>[0],
  after: Parameters<typeof changedOtherwise>[1],
  /** What came to the branch with the session, the base's included. */
  came: string[],
): Promise<Result<{ files: string[] }, CompareErrorCode>> {
  const none = ok({ files: [] })
  const press = timelineOf(run).findLast((e) => e.event === PULL_RUN.asked)
  const task = untried(run)
  if (!run.merge || run.mergeBy === null || press?.fix) return none
  if (!task || !onlyClash(task, run)) return none
  const own = changedOtherwise(before, after, (file) => came.includes(file))
  if (own.length === 0) return none
  const base = await forge.compare(repo, run.headSha, run.baseRef)
  if (!base.ok && base.code !== "TOO_LARGE") return base
  const both = onBothSides(before, base.ok ? base : { files: [] })
  return ok({ files: own.filter((file) => !both.has(file)) })
}

/** What the next press of Merge has to know, beside what it had to before. */
const changedToo = (
  run: PullRun,
  files: string[],
  note: string | null,
  asks: string | null = null,
) => ({
  protectedFiles: [...new Set([...run.protectedFiles, ...files])],
  protectedWhy:
    [run.protectedWhy, readProtectedWhy(note), asks]
      .filter(Boolean)
      .join(" ") || null,
})

/** A branch a session may have pushed: never one of the pull request's. */
function usableBranch(
  branch: string | undefined,
  run: PullRun,
  repo: Repo,
): string | null {
  return branch &&
    /^[\w][\w./-]{0,199}$/.test(branch) &&
    !branch.includes("..") &&
    !branch.toLowerCase().startsWith(EXTRA_BRANCH_PREFIX) &&
    ![run.headRef, run.baseRef, repo.baseBranch, repo.targetBranch].includes(
      branch,
    )
    ? branch
    : null
}

/** Refused for the usage limit: the run is where it was, no try used up. */
async function notTaken(db: Db, run: PullRun, before: PullRun, now: Date) {
  const said = timelineOf(run).at(-1)?.event === LIMIT.refused
  await movePull(
    db,
    run,
    {
      state: before.state,
      attempts: before.attempts,
      limitedAt: before.limitedAt,
      error: null,
    },
    now,
    said ? undefined : LIMIT.refused,
    LIMIT.refusedDetail,
  )
}

/** The session stopped on the usage limit: it goes on when that has reset. */
async function hold(db: Db, run: PullRun, now: Date, limit: MetLimit) {
  await noteLimit(db, fixerIdOf(run), limit, run.startedAt, now)
  await movePull(
    db,
    run,
    { state: "queued", limitedAt: now, blockedOn: null, error: null },
    now,
    LIMIT.stopped,
    LIMIT.stoppedDetail,
  )
}

/** To a session that stopped on the usage limit, or waited for checks. */
async function goOnWords(
  db: Db,
  run: PullRun,
  wrong: FailedCheck[],
  confidential: boolean,
  unheard: Message[],
) {
  const why = run.outsideSince && wokenFor(run)
  const repo = await onGithub(db, run.repoId)
  return [
    ...(why
      ? [OUTSIDE.words[why], currentFailure({ checks: wrong })]
      : [LIMIT.words]),
    ...(confidential ? [CONFIDENTIAL_WORDS] : []),
    ...unheardWords(run, unheard),
    RESUME.goOn,
    ...(repo ? [`${OUTSIDE.rules}\n${outsideRules(repo)}`] : []),
  ].join("\n\n")
}

/**
 * The same session goes on, or a new one starts when it is lost. `stoppedAt`:
 * when it stopped on the usage limit, or began to wait for checks.
 */
async function goOn(
  db: Db,
  run: PullRun,
  sessionId: string,
  stoppedAt: Date,
  wrong: FailedCheck[],
  now: Date,
): Promise<void> {
  const fixer = await fixerOf(db, run)
  const poll = await fixer.poll(sessionId)
  const there =
    poll.ok && poll.state === "gone" ? await fixer.unarchive(sessionId) : poll
  if (!there.ok && there.code === "UNAVAILABLE") {
    // It must not hold its repository for good.
    const noted = eventAt(run, NO_SESSION)
    const since = noted && noted > stoppedAt ? noted : null
    if (since && now.getTime() - since.getTime() > UNHEARD_MS) {
      return startAgain(db, run, now, there.message)
    }
    await movePull(
      db,
      run,
      { error: there.message },
      now,
      since ? undefined : NO_SESSION,
      there.message,
    )
    return
  }
  const alone =
    poll.ok && run.limitedAt !== null && wentOnAlone(poll, run.limitedAt)
  // Stored before the call: after a crash during it, a new session starts.
  const starting = await movePull(
    db,
    run,
    { state: "starting", limitedAt: null, blockedOn: null, error: null },
    now,
  )
  if (!starting) return
  const untold =
    !alone && !run.toldConfidentialAt && (await confidentialPull(db, run))
  // One that went on by itself gets them in the next pass.
  const unheard = alone ? [] : await unheardOf(db, run.id)
  if (!alone) {
    await mayAskAgain(db, { pullRunId: run.id }, run.limitedAt !== null)
    const keyCall = await nextKeyCall(db, { pullRunId: run.id }, now)
    const sent = there.ok
      ? await fixer.send(
          sessionId,
          [
            await goOnWords(db, run, wrong, untold, unheard),
            ...(keyCall ? [keyAgain(keyCall)] : []),
          ].join("\n\n"),
        )
      : there
    if (!sent.ok) {
      const limit = limitInError(sent.message, now)
      if (limit) {
        await noteRefusal(db, fixerIdOf(run), limit, now)
        return notTaken(db, starting, run, now)
      }
      return startAgain(db, starting, now, sent.message)
    }
    await markHeard(db, unheard, now)
  }
  const last = poll.ok ? new Date(poll.lastMessage?.at ?? NaN) : null
  const running = await movePull(
    db,
    starting,
    {
      state: "running",
      startedAt: now,
      heardAt: alone ? null : last && !Number.isNaN(+last) ? last : now,
      ...(untold ? { toldConfidentialAt: now } : {}),
    },
    now,
    RESUME.resumed,
  )
  if (!running) {
    // Stopped, put on hold, or written to, while the message went in.
    const current = await db.pullRun.findUnique({ where: { id: run.id } })
    const works = current && !isOver(current.state)
    if (works && current.sessionId === sessionId) return
    await endSession(db, run, now)
  }
}

/** The session is lost: a new one starts. */
async function startAgain(db: Db, run: PullRun, now: Date, why: string) {
  const again = await movePull(
    db,
    run,
    {
      state: "starting",
      attempts: Math.max(0, run.attempts - 1),
      sessionId: null,
      sessionUrl: null,
      limitedAt: null,
      heardAt: null,
      blockedOn: null,
    },
    now,
    PULL_RUN.goneSession,
    why,
  )
  if (again) await endSession(db, run, now)
}

/**
 * The pull request is not what the run was for any more: the run ends, or goes
 * on at the new head where a bot only rebased the update somebody wants merged.
 * False: nothing changed.
 */
async function overtaken(
  db: Db,
  run: PullRun,
  now: Date,
  {
    pr,
    linked,
    sha,
  }: { pr: ForgePullRequestState; linked: Linked; sha: string | null },
  { expected = run.headSha, note }: { expected?: string; note?: string | null },
): Promise<boolean> {
  let why = changed(pr, sha, run, expected)
  // A verdict is for the head it judged: only a person's press outlives this.
  if (why === PULL_RUN.pushed && run.merge && run.mergeBy !== null) {
    const repo = await db.repo.findUniqueOrThrow({ where: { id: run.repoId } })
    const isProtected = picomatch(protectedFor(repo), { dot: true })
    const rebase = await readRebase(linked, run, pr, sha, (file) =>
      isProtected(file),
    )
    if (!rebase.ok) {
      await forgeTrouble(db, run, now, rebase.message)
      return true
    }
    if (rebase.same) {
      const { dropped, kept } = rebase
      const moved = await movePull(
        db,
        run,
        {
          ...FROM_THE_START,
          // Red again, it goes back to the fixer from there.
          state: "checking",
          checkingAt: now,
          // `startSha` stays: what ran on the commit they saw has to run here.
          headSha: sha!,
          ...(dropped ? { failures: startOver(run), note: null } : {}),
          ...(dropped && !kept
            ? { protectedFiles: [], protectedWhy: null }
            : {}),
        },
        now,
        PULL_RUN.rebasedByBot,
        PULL_RUN.rebasedTo(pr.author, sha!.slice(0, 7), dropped),
      )
      if (moved) {
        // A session at work has the old commits.
        await endSession(db, run, now)
        await wakeRepo(db, run.repoId, "pull request rebased")
      }
      return true
    }
    if (rebase.others) {
      why = PULL_RUN.otherProtected(oneLine(rebase.others.join(", ")))
    }
  }
  // A bot pushes first and writes the new title after that.
  const other =
    !why && eventAt(run, PULL_RUN.rebasedByBot) && !sameTitle(pr, run)
  if (!why && !other) return false
  await end(db, run, now, "stopped", why ?? PULL_RUN.otherUpdate, { note })
  return true
}

/**
 * Somebody else merged it while the run had its session, or was about to. A
 * merge that was asked for is there then; other work was not needed any more.
 */
async function mergedByOther(
  db: Db,
  run: PullRun,
  now: Date,
  extra: { note?: string | null } = {},
): Promise<void> {
  const state = run.merge ? "merged" : "cancelled"
  await end(db, run, now, state, PULL_RUN.mergedByOther, extra)
  await settleMerged(db, run, now)
}

/**
 * Its session is still at work, or waits for a person: is there anything left
 * to work on? A pull request that is merged or closed ends the run, which gives
 * its place away. An answer the forge does not give changes nothing.
 */
async function watchPull(db: Db, runId: string, now: Date): Promise<void> {
  const run = await db.pullRun.findUnique({ where: { id: runId } })
  if (!run?.sessionId || (run.state !== "running" && run.state !== "blocked")) {
    return
  }
  const linked = await forgeFor(db, run.repoId)
  if (!linked.ok) return
  const found = await linked.forge.getPullRequest(linked.repo, run.prNumber)
  if (!found.ok) return
  const { merged, state } = found.pullRequest
  if (!merged && state !== "closed") return
  // Before the run ends: after a crash in between, the next pass ends it.
  await (await fixerOf(db, run)).stop(run.sessionId)
  if (merged) await mergedByOther(db, run, now)
  else await end(db, run, now, "stopped", PULL_RUN.closed)
}

/**
 * When its session stopped, which then goes on: on the usage limit, or to wait
 * for something outside. Null: it starts a new one.
 */
export const stoppedAt = (run: PullRun): Date | null =>
  // Not from `starting`: a pass that stopped there may have sent it already.
  run.sessionId === null
    ? null
    : (run.limitedAt ?? (run.state === "queued" ? run.outsideAt : null))

/**
 * `session`: whether one may start or go on in this pass. `given`: where a new
 * one goes. Left out: it is chosen here.
 */
async function start(
  db: Db,
  run: PullRun,
  now: Date,
  { session: allowed = true, choice: given }: Pass,
): Promise<void> {
  const repo = await db.repo.findUniqueOrThrow({
    where: { id: run.repoId },
    include: {
      org: {
        select: { pullCare: true, pullRule: true, fixInstructions: true },
      },
    },
  })
  const unheard = await unheardOf(db, run.id)
  // A person waits for this in the chat.
  const asked = unheard.length > 0
  // One under way is finished; one not started yet is dropped.
  if (run.attempts === 0) {
    if (!repo.fixingEnabled) {
      await end(db, run, now, "cancelled", PULL_RUN.fixingOff)
      return
    }
    // A merge by the rule goes with it. One that a person pressed for stays.
    const wanted = asked || askedInChat(run)
    if (run.mergeBy === null && !repo.org.pullCare && !wanted) {
      await end(db, run, now, "cancelled", PULL_RUN.careOff)
      return
    }
  }
  const seen = await look(db, run)
  if (!seen.ok) return forgeTrouble(db, run, now, seen.message)
  const { pr, linked } = seen
  if (pr.merged) {
    return mergedByOther(db, run, now)
  }
  if (!pr.ownBranch) {
    await end(db, run, now, "stopped", PULL_RUN.fork)
    return
  }
  if (await overtaken(db, run, now, seen, {})) return
  const claimed = await fixClaim(db, run.repoId, {
    number: run.prNumber,
    head: run.headRef,
  })
  if (claimed) {
    if (run.merge) {
      await waitFor(db, run, claimed, pr.mergeable === false, now)
    } else {
      await end(db, run, now, "cancelled", PULL_RUN.claimed(claimed.number))
    }
    return
  }
  const checks = await failingOn(db, linked, run)
  if (!checks.ok) return forgeTrouble(db, run, now, checks.message)
  const fine = checks.failing.length === 0 && pr.mergeable !== false
  // After a person's press there is nothing left to judge.
  let judging = run.judging && !run.merge
  const inChat = askedInChat(run)
  const unfixed = asked || ((run.merge || inChat) && isUnfixed(run))
  if (fine) {
    // The forge has not said yet whether it conflicts: the next pass asks.
    if (pr.mergeable === null) return forgeAnswered(db, run, now)
    // Green after all, or on its way there: what a press waits for.
    // Cancelled checks only have to run again, which `check` sees to.
    const stopped = checks.runs.some((row) => row.stopped)
    if (!unfixed && (run.merge || run.outsideSince || stopped)) {
      await movePull(
        db,
        run,
        { state: "checking", checkingAt: now, blockedOn: null, error: null },
        now,
      )
      return
    }
    if (!unfixed && checks.none) {
      const held = await holdsChecks(linked, run)
      if (!held.ok) return forgeTrouble(db, run, now, held.message)
      if (held.held) {
        // `check` starts them, and then it is judged.
        await movePull(
          db,
          run,
          { state: "checking", checkingAt: now, blockedOn: null, error: null },
          now,
        )
        return
      }
      if (judging) {
        await end(db, run, now, "stopped", JUDGE.noChecks, {
          verdict: "person",
          reason: JUDGE.noChecks,
        })
        return
      }
    }
    if (!unfixed && !judging) {
      await end(db, run, now, "cancelled", PULL_RUN.fine)
      return
    }
  }

  const listed = await linked.forge.listOpenPullRequests(linked.repo)
  if (!listed.ok) return forgeTrouble(db, run, now, listed.message)
  if (sharedHead(run.headRef, repo, listed)) {
    await end(db, run, now, "stopped", PULL_RUN.shared)
    return
  }

  if (judging) {
    const may = await whyPerson(db, run, linked)
    if (!may.ok) return forgeTrouble(db, run, now, may.message)
    if (may.why && fine) {
      await end(db, run, now, "stopped", may.why, {
        verdict: "person",
        reason: may.why,
      })
      return
    }
    if (may.why) {
      // It is still got green, for a person to merge.
      const plain = await movePull(db, run, { judging: false }, now)
      if (!plain) return
      run = plain
      judging = false
    }
  }
  const rule = {
    rule: ruleFor(repo.org.pullRule, judging),
    appRules: await appRules(db, repo.id),
  }
  // Not one whose session began already, or that a person wrote about.
  if (judging && fine && !unfixed && run.attempts === 0) {
    const spared = await sparedSession(db, run, linked, rule, now)
    if (spared) {
      const { outcome, ...said } = spared
      await end(db, run, now, "stopped", outcome, {
        ...said,
        verdict: "person",
      })
      return
    }
  }

  if (!allowed) return forgeAnswered(db, run, now)
  const stopped = stoppedAt(run)
  const choice = stopped
    ? null
    : (given ?? (await chooseFixer(db, { pull: run }, now)))
  if (choice && !choice.seat) {
    if ("reason" in choice) {
      const { reason } = choice
      // Those that did not start it had their tries, and no other can take it.
      if (givenUpOn(run).length > 0 && (choice.spent || !choice.every)) {
        await sessionFailed(db, run, now, run.error ?? reason)
        return
      }
      await movePull(db, run, { blockedOn: reason, error: null }, now)
      return
    }
    return forgeAnswered(db, run, now)
  }
  const seat = choice?.seat
  const fixer = seat ? await fixerById(db, seat.id) : await fixerOf(db, run)
  const status = await fixer.status()
  if (!status.ok || !status.signedIn) {
    await movePull(
      db,
      run,
      {
        blockedOn: status.ok ? PULL_RUN.signedOut : status.message,
        error: null,
      },
      now,
    )
    return
  }
  const conflicts = pr.mergeable === false
  const wrong = [
    ...(unfixed
      ? [{ name: OPINION.asked, url: null, step: null, error: run.toFix }]
      : []),
    ...(await whatFails(
      linked,
      checks.failing,
      conflicts ? run.baseRef : null,
    )),
  ]
  if (!seat) return goOn(db, run, run.sessionId!, stopped!, wrong, now)
  if (outOfTries(run)) {
    await sessionFailed(db, run, now, run.error ?? PULL_RUN.noSession)
    return
  }
  const extra = await readsForPull(db, run, repo)
  if (!extra.ok) return forgeTrouble(db, run, now, extra.message)
  const attached = extra.reads.filter(isAttached).map((read) => read.repo)
  // Interrupted while that one was sent on.
  if (await endSession(db, run, now)) {
    // Never two at work: the next pass sees whether it has ended.
    const change = { sessionId: null, sessionUrl: null, blockedOn: LEFT.waits }
    await movePull(db, run, change, now)
    return
  }
  const failures = untried(run)
    ? failuresOf(run)
    : withFailure(run, "code", wrong, true).failures
  const askCall = await newAskCall(
    db,
    { pullRunId: run.id },
    { fixerId: seat.id, environment: environmentAt(repo, seat.id) },
    now,
  )
  const endTools =
    askCall !== null &&
    (await hasSessionTools(linked, {
      branch: run.headRef,
      reads: attached.length,
    }))
  const confidential = await confidentialPull(db, run)
  const task = buildPullTask({
    askCall,
    endTools,
    repo: repo.fullName,
    number: run.prNumber,
    title: pr.title,
    author: pr.author,
    headRef: run.headRef,
    baseRef: run.baseRef,
    ...rule,
    judge: judging,
    // One that merges by the rule has no press behind it.
    askedFor: run.merge && run.mergeBy !== null,
    askedInChat: inChat,
    sentBack: run.toFix === PULL_RUN.sentBack,
    knownStep: run.merge ? run.acceptedHold : null,
    // The chat below has the words themselves.
    toFix: unfixed && !inChat ? run.toFix : null,
    update: listed.pullRequests.some(
      (pull) => pull.number === run.prNumber && isUpdate(pull),
    ),
    draft: pr.draft,
    running: checks.runs.some(isUnderWay),
    conflicts,
    failing: wrong.filter(
      ({ name }) =>
        name !== PULL_RUN.conflictsWith(run.baseRef) && name !== OPINION.asked,
    ),
    // The one it is about now is above.
    earlier: failures.filter((row) => row.kind !== "code" || row.tried),
    ageDays: Math.max(
      0,
      Math.floor((now.getTime() - pr.createdAt.getTime()) / DAY),
    ),
    openedAt: pr.createdAt,
    protectedPaths: protectedFor(repo),
    ...(await pullTalk(db, run, endTools)),
    generalInstructions: repo.org.fixInstructions,
    instructions: repo.fixerInstructions,
    reads: extra.reads,
    fixedPrivate: extra.fixedPrivate,
    reruns: (await onGithub(db, run.repoId)) !== null,
    confidential,
    solved: eventAt(run, FINDING.over) !== null,
    pushed: cutBefore(run)?.branch ?? null,
  })
  // Stored before the call: a crash during it still counts as a try.
  const starting = await movePull(
    db,
    run,
    {
      state: "starting",
      attempts: run.attempts + 1,
      conflicted: run.conflicted || conflicts,
      failures,
      taskText: withoutCode(task, askCall),
      ruleKey: ruleKey(rule),
      toldConfidentialAt: confidential ? now : null,
      sessionId: null,
      sessionUrl: null,
      fixerId: seat.id,
      fixerName: seat.name,
      fixerModel: null,
      fixerWhy: seat.why,
      blockedOn: null,
      error: null,
    },
    now,
    ...(extra.left.length > 0
      ? [READS.leftOut, READS.leftOutWhy(extra.left)]
      : []),
  )
  if (!starting) return

  const session = await fixer.start({
    repo: repo.fullName,
    baseBranch: run.headRef,
    ...(attached.length > 0 ? { readRepos: attached } : {}),
    task,
    title: `Pull request #${run.prNumber} of ${repo.fullName}`,
    environmentId: environmentAt(repo, seat.id),
  })
  if (!session.ok) {
    const limit = limitInError(session.message, now)
    if (limit) {
      await noteRefusal(db, seat.id, limit, now)
      return notTaken(db, starting, run, now)
    }
    const { passed, waits, data } = didNotStart(starting, run, seat)
    if (
      session.code === "CONFLICT" ||
      (!passed && !waits && starting.attempts >= MAX_ATTEMPTS)
    ) {
      await sessionFailed(db, starting, now, session.message)
      return
    }
    await movePull(
      db,
      starting,
      {
        ...data,
        error: session.message,
        ...(waits ? { state: "queued" } : {}),
      },
      now,
      waits
        ? FIXERS.waitsForUsage(seat.name)
        : passed
          ? FIXERS.passedOver(seat.name)
          : "Session did not start",
      session.message,
    )
    return
  }
  await markHeard(db, unheard, now)
  // A person may have written to the run while it started.
  let current: PullRun | null = starting
  for (let tried = 0; current?.state === "starting" && tried < 3; tried++) {
    const running: PullRun | null = await movePull(
      db,
      current,
      {
        state: "running",
        sessionId: session.externalId,
        sessionUrl: session.url,
        fixerModel: modelOf(session.model),
        failedFixers: [],
        startedAt: now,
        heardAt: null,
        limitedAt: null,
        worked: true,
      },
      now,
      "Session started",
      [
        FIXERS.ranOn(seat.name, modelOf(session.model)),
        seat.why.replace(/\.$/, ""),
        ...(session.readsLeft ? [READS.overLimit(session.readsLeft)] : []),
      ].join(". "),
    )
    if (running) return
    current = await db.pullRun.findUnique({ where: { id: run.id } })
  }
  // Stopped while it was starting.
  await endSession(db, { ...starting, sessionId: session.externalId }, now)
}

/** Whether a session that was woken has said something since. */
function heard(run: PullRun, { lastMessage }: FixerPoll): boolean {
  if (!run.heardAt) return true
  if (!lastMessage) return false
  const at = Date.parse(lastMessage.at ?? "")
  return Number.isNaN(at)
    ? !saysLimit(lastMessage.text)
    : at > run.heardAt.getTime()
}

/**
 * The session did what it can: something outside the code has to pass. It is
 * kept, gives its place away, and nobody is asked. No try of its failed, so
 * `failures` stays as it is. What failed in a batch is tested anew after this,
 * so there it was a try, to compare the next failure with.
 */
async function waitOutside(db: Db, run: PullRun, now: Date, note: string) {
  const last = untried(run)
  const inBatch = await forgetVerdict(db, { pullRunId: run.id })
  const waits = await movePull(
    db,
    run,
    {
      state: "checking",
      checkingAt: now,
      ...startWait(run, note, last && failureKey(last.checks), now),
      ...(inBatch ? { failures: withTry(run, { files: [], said: note }) } : {}),
      blockedOn: null,
      error: null,
    },
    now,
    OUTSIDE.waits,
    note,
  )
  if (waits) await wakeRepo(db, waits.repoId, "pull request waits for checks")
}

/**
 * Did what it waits for pass? The run to go on judging as any other, or null
 * where it goes on waiting, is back with its session, or with a person.
 */
async function watchOutside(
  db: Db,
  run: PullRun,
  now: Date,
  seen: Seen,
  fixing: boolean,
): Promise<PullRun | null> {
  const over = async (event: string) => {
    const judged = await movePull(
      db,
      run,
      { ...NOT_OUTSIDE, checkingAt: now, error: null },
      now,
      event,
    )
    if (judged) await archive(db, judged)
    return judged
  }
  if (seen.state === "passed") return over(OUTSIDE.passed)
  const { step, failureKey } = afterLook(run, seen, now)
  if (step === "ask") {
    const failed = seen.state === "failed"
    const why = OUTSIDE.question(
      run.outsideNote ?? OUTSIDE.noReason,
      failed ? (seen.checks[0]?.url ?? null) : null,
      failed,
      run.merge ? PULL_RUN.outsideMerge : PULL_RUN.outsideAlone,
    )
    if (run.merge) await needsPerson(db, run, now, why)
    else await end(db, run, now, "stopped", why)
    return null
  }
  if (step === "wait" || seen.state !== "failed") {
    await movePull(db, run, { failureKey, error: null }, now)
    return null
  }
  if (!fixing) return over(PULL_RUN.fixingOff)
  const back = await movePull(
    db,
    run,
    {
      state: "queued",
      checkingAt: null,
      failures: withFailure(run, "code", seen.checks).failures,
      failureKey,
      error: null,
    },
    now,
    OUTSIDE[step],
    seen.checks.map((row) => `${row.name} ${row.url ?? ""}`.trim()).join(", "),
  )
  if (back) await wakeRepo(db, back.repoId, "pull request to fix")
  return null
}

/**
 * Whether its session pushed more commits, after it asked a person or
 * (`askedAt` is "any") at all.
 */
async function pushedMore(
  db: Db,
  run: PullRun,
  poll: FixerPoll,
  askedAt: Date | null | "any",
  overdue: boolean,
): Promise<Result<{ pushed: boolean }>> {
  const repo = await db.repo.findUniqueOrThrow({ where: { id: run.repoId } })
  const branch = usableBranch(branchToLookFor(poll), run, repo)
  const linked = await forgeFor(db, run.repoId)
  if (!branch || !linked.ok) return NOT_PUSHED
  const work = { branch, from: run.headSha }
  const more =
    askedAt === "any"
      ? await pushedWork(linked, work)
      : await pushedSince(linked, askedAt, work)
  return more.ok || !overdue ? more : NOT_PUSHED
}

async function watch(db: Db, current: PullRun, now: Date): Promise<void> {
  let run = current
  const fixer = await fixerOf(db, run)
  const overdue =
    run.startedAt !== null &&
    now.getTime() - run.startedAt.getTime() > SESSION_TIMEOUT_MS
  // It goes on with them, whatever it said before.
  const taken = overdue ? null : await tellUnheard(db, run, now)
  if (taken) return
  if (taken === false) {
    // What it said counts, then. The run was written to meanwhile.
    run = await db.pullRun.findUniqueOrThrow({ where: { id: run.id } })
    if (run.sessionId !== current.sessionId || isOver(run.state)) return
  }
  if (!run.sessionId) {
    await sessionFailed(db, run, now, PULL_RUN.lost)
    return
  }
  const answer = await fixer.poll(run.sessionId)
  if (!answer.ok) {
    if (overdue) {
      await cutShort(db, run, now, answer.message, { onlyElsewhere: true })
    } else await movePull(db, run, { error: answer.message }, now)
    return
  }
  const { poll: seenNow, event, lost: cut } = readLost(run, answer, now)
  if (event) {
    const noted = await movePull(db, run, {}, now, event)
    if (!noted) return
    run = noted
  }
  const polled = await heardReply(db, { pull: run }, seenNow, now)
  const fresh = heard(run, apart(polled).poll)
  // Read after the poll: a turn that ended made its calls before that.
  const asked = await askedByCall(db, { pullRunId: run.id })
  const isEnd = (text: string) =>
    Boolean(
      readAbandon(text) ||
      readClose(text) ||
      readIgnore(text) ||
      readHoldUntil(text) ||
      readLeft(text) ||
      readVerdict(text) ||
      readStep(text) ||
      readNote(text) ||
      readOutside(text),
    )
  const wentOn = async () =>
    fresh ? pushedMore(db, current, polled, asked!.at, overdue) : NOT_PUSHED
  const whole = await withSaid(polled, asked, { isEnd, pushed: wentOn })
  if (!whole.ok) {
    await movePull(db, run, { error: whole.message }, now)
    return
  }
  const { poll: heardFrom, told } = apart(whole.poll)
  const joined = await withAsked(heardFrom, asked, {
    allowed: PULL_ASKS,
    isEnd,
    pushed: wentOn,
  })
  if (!joined.ok) {
    await movePull(db, run, { error: joined.message }, now)
    return
  }
  const reported = joined.poll
  const message = reported.lastMessage?.text
  // A person's press or cancel meanwhile counts over the verdict.
  const acts = run.judging && !run.merge
  const verdict = readVerdict(message)
  // Then it only says that it can be closed.
  const ignore = readIgnore(message)
  const close =
    readClose(message) ??
    (ignore ? { why: ignore, sure: false } : null) ??
    (verdict?.verdict === "close" && !acts
      ? { why: verdict.reason, sure: false }
      : null)
  const abandoned = readAbandon(message)
  // Its form apart: what it has not filled in, Kaido adds (./ask).
  const form = abandoned && readAsk(abandoned.note, PULL_ASKS)
  const until = readHoldUntil(message)
  const left =
    close?.why ??
    until ??
    readLeft(message) ??
    (form && (form.note ?? form.draft.question ?? abandoned.note))
  const step = left ? null : readStep(message)
  const outside = left ? null : readOutside(message)
  // Its last words are an end Kaido knows.
  const atEnd = Boolean(left || verdict || step || outside || readNote(message))
  const finished = atEnd || told.length > 0
  const toldLast = [eventAt(run, LIMIT.stopped), run.toldConfidentialAt]
  const poll = readQuiet(reported, finished && fresh, toldLast, now)
  // What it pushed without a word can be half of it.
  const lostTurn = cut && !(atEnd && saidAfter(poll, toldLast))
  await noteModel(db, { pull: run }, poll)
  const recorded = await confirmLimit(
    db,
    fixerIdOf(run),
    recordedLimit(poll, now),
    now,
  )
  const ended = poll.state === "turn_ended" || poll.state === "gone"
  const work =
    recorded && ended && fresh && onlyRecorded(poll, finished, now)
      ? await pushedMore(db, run, poll, "any", overdue)
      : NOT_PUSHED
  if (!work.ok) {
    await movePull(db, run, { error: work.message }, now)
    return
  }
  const limit = await confirmLimit(
    db,
    fixerIdOf(run),
    ended && fresh ? endedOnLimit(poll, finished || work.pushed, now) : null,
    now,
  )
  if (limit) return hold(db, run, now, limit)
  if (ended && fresh && message) {
    await noteTurnEnd(db, { pullRunId: run.id }, now)
  }
  // Right after it was woken, its record can still be the one from before.
  const tells =
    (ended && fresh) ||
    (poll.state === "working" &&
      run.startedAt !== null &&
      now.getTime() - run.startedAt.getTime() >= PROOF_MS)
  if (recorded && tells) {
    await noteLimit(db, fixerIdOf(run), recorded, run.startedAt, now)
  } else if (!recorded && (tells || poll.state === "blocked")) {
    await sessionWorks(db, fixerIdOf(run), run.startedAt, now)
  }
  if (!overdue && (poll.state === "blocked" || poll.state === "working")) {
    await tellPullConfidential(db, run)
  }
  if (poll.state === "blocked" && poll.permission) {
    await onPermission(
      db,
      run,
      poll.permission,
      now,
      async ({ person }, entry) => {
        const moved = await movePull(
          db,
          run,
          {
            ...(person
              ? { state: "blocked", blockedOn: PERMISSION.waits }
              : { state: "running", blockedOn: null }),
            // The time it waited for a person does not count.
            ...(!person && run.state === "blocked" ? { startedAt: now } : {}),
            error: null,
          },
          now,
          entry?.event,
          entry?.detail,
          entry?.facts,
        )
        return moved !== null
      },
    )
    return
  }
  if (poll.state === "blocked") {
    const blockedOn = oneLine(poll.blockedOn ?? "The session waits for you.")
    await movePull(
      db,
      run,
      { state: "blocked", blockedOn, error: null },
      now,
      run.state === "blocked" ? undefined : "Waiting for you",
      blockedOn,
    )
    return
  }
  if (poll.state === "working") {
    if (run.state === "blocked") {
      await movePull(
        db,
        run,
        { state: "running", blockedOn: null, startedAt: now },
        now,
        "Session resumed",
      )
    } else if (recorded) {
      // Its time does not run while the account is out of usage.
      await movePull(db, run, { startedAt: now }, now)
    } else if (overdue) {
      const works = await stopSession(db, run)
      const why = works ? LEFT.tooLong : PULL_RUN.tooLong
      await cutShort(db, run, now, why, { poll, onlyElsewhere: true })
    }
    return
  }

  // The turn that ended is the one before it was woken.
  if (!fresh) {
    const lost =
      poll.state === "gone" ||
      now.getTime() - (run.startedAt ?? now).getTime() > UNHEARD_MS
    if (!lost) return
    const again =
      recorded ??
      (poll.lastMessage?.at
        ? null
        : await confirmLimit(
            db,
            fixerIdOf(run),
            endedOnLimit(poll, false, now),
            now,
          ))
    return again
      ? hold(db, run, now, again)
      : startAgain(db, run, now, RESUME.silent)
  }

  const findings = await keepFindings(db, { pull: run }, told, now)
  const line = await toldLine(db, findings)
  if (line) {
    const noted = await movePull(db, run, {}, now, FINDING.noted, line)
    if (!noted) return
    run = noted
  }
  if (lostTurn) {
    return cutShort(db, run, now, FIXERS.turnLost, { poll, said: message })
  }
  // Only what stopped it can be waited for.
  const waitsFor =
    abandoned?.reason === "needs_person" && !close
      ? (await issueToWaitFor(db, { pull: run }, findings, now))?.issue.id
      : undefined

  // The turn ended. Words that say "leave it" count over anything pushed.
  if (close) {
    // Closed by a person, the bot does not offer that version again.
    const ignores = ignore !== null && (await runsOnUpdate(db, run))
    // A merge that was asked for is dropped: they decide again.
    const over = await end(db, run, now, "stopped", close.why, {
      closeWhy: close.why,
      detail: ignores ? UPDATE.ignore : CLOSE.recommended,
      ...(ignores ? { ask: IGNORES } : {}),
    })
    if (over && close.sure) await closeByItself(db, over, now)
    return
  }
  // Not against a person who asked for something: they get its words.
  if (
    until &&
    !run.merge &&
    !askedInChat(run) &&
    (await runsOnUpdate(db, run))
  ) {
    const over = await end(db, run, now, "stopped", UPDATE.held, {
      note: until,
      detail: until,
    })
    if (over) await holdUpdate(db, over, until, now)
    return
  }
  if (left && run.merge && abandoned?.reason === "needs_person") {
    // What stops it is outside the code. Once that is solved it merges.
    const failures = withTry(run, { files: [], said: left })
    await needsPerson(db, run, now, left, {
      failures,
      ask: form?.draft,
      waitingForIssueId: waitsFor,
    })
    return
  }
  if (left) {
    await end(db, run, now, "stopped", until ?? PULL_RUN.leftAlone, {
      note: left,
      detail: left,
      ask: form?.draft,
      waitingForIssueId: waitsFor,
    })
    return
  }
  if (step && run.holdWhy !== step.why) {
    // Kept whatever becomes of what it pushed.
    const kept = await movePull(db, run, { holdWhy: step.why }, now)
    if (!kept) return
    run = kept
  }
  const note = (verdict ?? step ?? { note: readNote(message) }).note
  const said =
    note ?? outside ?? verdict?.reason ?? (message ? plain([message]) : null)
  const repo = await db.repo.findUniqueOrThrow({ where: { id: run.repoId } })
  const branch = usableBranch(branchToLookFor(poll), run, repo)
  const seen = await look(db, run)
  if (!seen.ok) return forgeTrouble(db, run, now, seen.message)
  const { pr, linked, sha } = seen
  if (pr.merged) {
    return mergedByOther(db, run, now, { note })
  }
  if (verdict?.verdict === "close") {
    return closeJudged(db, run, seen, verdict, now)
  }
  const found = branch
    ? await linked.forge.getBranch(linked.repo, branch)
    : null
  if (found && !found.ok) return forgeTrouble(db, run, now, found.message)
  const pushed = found?.branch?.sha
  // Already added: Kaido stopped before it could say so.
  const added = Boolean(pushed) && sha === pushed && pushed !== run.headSha
  const expected = added ? pushed! : run.headSha
  if (await overtaken(db, run, now, seen, { expected, note })) return
  const nothing = !branch || !pushed || pushed === run.headSha
  // What is still wrong with it is in the way too.
  const waitsUntil =
    verdict?.until &&
    acts &&
    !(nothing && (run.conflicted || untried(run)?.checks.length))
      ? await acceptWait(db, run, verdict.until, now)
      : null
  const judged =
    verdict && acts
      ? { verdict: verdict.verdict, reason: verdict.reason, waitsUntil }
      : {}
  // Another commit counts over it: that one is judged anew.
  if (nothing && outside && (await onGithub(db, run.repoId))) {
    return waitOutside(db, run, now, outside)
  }
  if (nothing && step) {
    await end(db, run, now, "stopped", HOLD.said, { note, detail: step.why })
    return
  }
  // It may have pushed the work it was asked for. A verdict needs no push.
  if (!branch && poll.unsure && (!verdict || verdict.verdict === "fix")) {
    return forgeTrouble(db, run, now, FIXERS.pushUnknown)
  }
  const byRule = acts && verdict?.verdict === "merge"
  if (nothing && (run.merge || byRule)) {
    // The checks say whether that was right: some fail only now and then.
    const looks = await movePull(
      db,
      run,
      {
        state: "checking",
        checkingAt: now,
        merge: true,
        ...judged,
        failures: withTry(run, { files: [], said }),
        note,
        blockedOn: null,
        error: null,
        ...NOT_OUTSIDE,
      },
      now,
      byRule ? JUDGE.verdict.merge : PULL_RUN.nothing,
      byRule ? verdict.reason : undefined,
    )
    if (looks) {
      await archive(db, looks)
      await wakeRepo(db, looks.repoId, "pull request session over")
    }
    return
  }
  // By a verdict to merge, also where it took a push to get there.
  const wanted = run.merge || byRule || (acts && verdict?.verdict === "fix")
  if (!branch || !pushed || pushed === run.headSha) {
    const why = waitsUntil
      ? JUDGE.waits
      : verdict?.verdict === "person"
        ? PULL_RUN.leftAlone
        : PULL_RUN.nothing
    await end(db, run, now, "stopped", why, { note, ...judged })
    return
  }
  // What the session changed, not what a merge of the base brought in. Looked
  // at also when the commits are on the branch already: a session can push.
  const [since, after, before] = await Promise.all([
    linked.forge.compare(linked.repo, run.headSha, pushed),
    linked.forge.compare(linked.repo, run.baseRef, pushed),
    linked.forge.compare(linked.repo, run.baseRef, run.headSha),
  ])
  for (const diff of [since, after, before]) {
    if (diff.ok) continue
    if (diff.code !== "TOO_LARGE") {
      return forgeTrouble(db, run, now, diff.message)
    }
    const why = added ? PULL_RUN.tooLargeAdded : PULL_RUN.tooLarge
    await end(db, run, now, "stopped", why, { note })
    return
  }
  if (!since.ok || !after.ok || !before.ok) return
  const own = new Set([...after.files, ...before.files])
  const isProtected = picomatch(protectedFor(repo), { dot: true })
  const touched = since.files.filter(
    (file) => own.has(file) && isProtected(file),
  )
  // Where the pull request changes one just as before, the rest is the base's.
  const hit = changedOtherwise(before, after, (file) => touched.includes(file))
  // A person who pressed Merge wanted the work, and presses again for these.
  const barred =
    run.merge && run.mergeBy !== null
      ? hit.filter((file) => !isWorkflow(file))
      : hit
  if (barred.length > 0) {
    const files = oneLine(barred.join(", "))
    const why = added
      ? PULL_RUN.protectedAdded(files)
      : PULL_RUN.protected(files)
    await end(db, run, now, "stopped", why, { note })
    return
  }
  const scripts = await scriptsChanged(
    db,
    repo,
    linked,
    { base: run.baseRef, head: pushed },
    wanted ? (since.changes ?? []).filter(({ path }) => own.has(path)) : [],
  )
  if (!scripts.ok) return forgeTrouble(db, run, now, scripts.message)
  const more = await beyondConflicts(linked, run, before, after, since.files)
  if (!more.ok) return forgeTrouble(db, run, now, more.message)
  const beyond = more.files.filter((file) => !hit.includes(file))
  const asks =
    [
      scripts.found && WORKFLOW_JUDGE.asks(scripts.found.why),
      beyond.length > 0 && `${PULL_RUN.beyondConflicts}.`,
    ]
      .filter(Boolean)
      .join(" ") || null
  const toSee = [...hit, ...(scripts.found?.files ?? []), ...beyond]
  let held = run
  if (!added) {
    // The last look before the push: a stop or another write wins over it.
    const claimed = await movePull(db, run, {}, now)
    if (!claimed) return
    held = claimed
    const moved = await linked.forge.advanceBranch(
      linked.repo,
      run.headRef,
      pushed,
      // Only for the merge that a person pressed for, and for what the base
      // branch has already.
      {
        workflows:
          since.files.some(isWorkflowFile) &&
          ((run.merge && run.mergeBy !== null) || !hit.some(isWorkflowFile)),
      },
    )
    if (!moved.ok && moved.code === "NO_WORKFLOWS") {
      await needsPermission(db, held, now, PULL_RUN.notPermittedPush, {
        failures: withTry(run, { files: since.files, said }),
        note,
        files: hit.filter(isWorkflowFile),
        push: { sha: pushed, files: toSee },
      })
      return
    }
    if (!moved.ok) {
      if (moved.code === "UNAVAILABLE" || moved.code === "RATE_LIMITED") {
        return forgeTrouble(db, held, now, moved.message)
      }
      await end(db, held, now, "stopped", PULL_RUN.refusedPush, { note })
      return
    }
  }
  const checking = await movePull(
    db,
    held,
    {
      state: "checking",
      headSha: pushed,
      checkingAt: now,
      merge: wanted,
      ...judged,
      failures: withTry(run, { files: since.files, said }),
      note,
      ...(toSee.length > 0 ? changedToo(run, toSee, note, asks) : {}),
      blockedOn: null,
      error: null,
      ...NOT_OUTSIDE,
    },
    now,
    COMMITS_ADDED,
    [pushed.slice(0, 7), hit.length > 0 && oneLine(PULLS.protected(hit, null))]
      .filter(Boolean)
      .join(". "),
  )
  if (checking) {
    await archive(db, checking)
    await wakeRepo(db, checking.repoId, "pull request session over")
  }
}

/**
 * The names of the checks that must show on a commit the fixer made: those of
 * the commit it started from, back through earlier runs that made that one. A
 * check that never registers is not a check that passed. `held`: what a bot
 * still waited for on its own commit. It says so only there, so the commit on
 * top is not free of it. `commits`: those that were looked at.
 */
export async function checksBefore(
  db: Db,
  linked: Linked,
  run: Pick<PullRun, "repoId" | "prNumber" | "startSha" | "headSha">,
): Promise<Result<{ names: string[]; held: string[]; commits: string[] }>> {
  const names = new Set<string>()
  const said = new Map<string, ForgeCheckRun["state"]>()
  const seen = new Set([run.headSha])
  let sha: string | undefined = run.startSha
  for (let step = 0; sha && step < 8; step++) {
    if (!seen.has(sha)) {
      seen.add(sha)
      const checks = await linked.forge.getChecks(linked.repo, sha)
      if (!checks.ok) return checks
      for (const { name, state } of checks.runs) {
        if (!saidByBot(name)) names.add(name)
        else if (!said.has(name)) said.set(name, state)
      }
    }
    const earlier: { startSha: string }[] = await db.pullRun.findMany({
      where: { repoId: run.repoId, prNumber: run.prNumber, headSha: sha },
      select: { startSha: true },
    })
    sha = earlier.find((row) => !seen.has(row.startSha))?.startSha
  }
  const held = [...said].filter(([, state]) => state === "pending")
  return ok({
    names: [...names],
    held: held.map(([name]) => name),
    commits: [...seen].filter((one) => one !== run.headSha),
  })
}

/** Since when its checks take their time: not while they were queued. */
const timedFrom = (run: PullRun) =>
  latest(run.checkingAt ?? run.createdAt, eventAt(run, MACHINE.over))

/** What the checks on a commit come to, for a pull request. */
function judge(
  runs: ForgeCheckRun[],
  required: string[],
  waited: number,
): "passed" | "failed" | "pending" | "none" {
  // Every check counts here, not only the required ones: all of it goes green.
  if (runs.some((check) => check.state === "failed")) return "failed"
  if (required.some((name) => !runs.some((check) => check.name === name))) {
    return "pending"
  }
  if (runs.length === 0) return waited >= CI_SETTLE_MS ? "none" : "pending"
  return judgeChecks(runs, [], waited).state
}

/**
 * Merges what a person asked to be merged, or what was judged so by the team's
 * rule, at the one commit that was checked.
 * The caller has looked: it is open, no draft, and green.
 */
export async function finishMerge(
  db: Db,
  run: PullRun,
  {
    pr,
    linked,
    movedAt = null,
  }: {
    pr: ForgePullRequestState
    linked: Linked
    /** When its last check finished. */
    movedAt?: Date | null
  },
  now: Date,
): Promise<void> {
  const waited = now.getTime() - (run.checkingAt ?? run.createdAt).getTime()
  const claimed = await fixClaim(db, run.repoId, {
    number: run.prNumber,
    head: run.headRef,
  })
  if (claimed) return waitFor(db, run, claimed, false, now)
  const held = await readHold(db, linked, {
    repoId: run.repoId,
    number: run.prNumber,
    head: run.headSha,
  })
  if (!held.ok) return forgeTrouble(db, run, now, held.message)
  if (held.why && held.why !== run.acceptedHold) {
    await end(db, run, now, "stopped", held.why)
    return
  }
  if (isUnfixed(run)) {
    await end(db, run, now, "stopped", OPINION.notFixed)
    return
  }
  const { ciFiles } = held
  if (ciFiles.length > 0) {
    const repo = await db.repo.findUniqueOrThrow({ where: { id: run.repoId } })
    if (run.mergeBy === null) {
      // By a verdict or a rule: only what the model finds fine.
      const range = { base: run.baseRef, head: run.headSha }
      const seen = await protectedIn(db, repo, linked, range)
      if (!seen.ok) return forgeTrouble(db, run, now, seen.message)
      if (seen.why) {
        await end(db, run, now, "stopped", seen.why)
        return
      }
    } else if (!repo.mergeWorkflows) {
      await end(db, run, now, "passed", PULL_RUN.onGithub)
      return
    }
  }
  if (run.protectedFiles.length > 0) {
    const answer = await judgeFixers(db, run, linked, held.files)
    if (answer && !answer.ok) return forgeTrouble(db, run, now, answer.message)
    const judged = answer && answer.judged
    if (!judged?.fine) {
      const why = judged && WORKFLOW_JUDGE.asks(judged.why)
      const noted =
        why && !run.protectedWhy?.includes(why)
          ? await movePull(
              db,
              run,
              {
                protectedWhy: [run.protectedWhy, why].filter(Boolean).join(" "),
              },
              now,
            )
          : run
      const said = run.protectedWhy?.includes(PULL_RUN.beyondConflicts)
        ? PULL_RUN.pressForBeyond(oneLine(run.protectedFiles.join(", ")))
        : PULL_RUN.pressAgain
      if (noted) await end(db, noted, now, "passed", said)
      return
    }
    // Fine: the press they gave covers it.
    const goesOn = await movePull(
      db,
      run,
      { protectedFiles: [], protectedWhy: null },
      now,
    )
    if (!goesOn) return
    run = goesOn
  }
  // Branch protection is never gone around, also where the App could.
  if (pr.blocked) {
    // Right after a push the forge may not have caught up.
    if (run.headSha !== run.startSha && waited < 2 * CI_SETTLE_MS) return
    if (run.mergeBy === null) {
      await end(db, run, now, "stopped", PULL_RUN.blocked)
    } else if (stuckOf(run)?.code === "forge_rule") {
      // They know. Looked at: not again for a while.
      await movePull(db, run, { error: null }, now)
    } else {
      // The press stays: it merges once the review is there.
      const stuck = { code: "forge_rule" as const }
      await needsPerson(db, run, now, PULL_RUN.blocked, { stuck })
    }
    return
  }
  const repo = await db.repo.findUniqueOrThrow({ where: { id: run.repoId } })
  if (repo.batching) {
    // Its batch merges it, once the slow checks passed there.
    const first = eventAt(run, BATCH.joined) === null
    const waits = await movePull(
      db,
      run,
      {
        state: "checking",
        blockedOn: null,
        error: null,
        awaits: { head: run.headSha, names: [] },
      },
      now,
      first ? BATCH.joined : undefined,
    )
    if (!waits) return
    const joined = await joinLine(
      db,
      linked,
      {
        repo,
        prNumber: run.prNumber,
        base: run.baseRef,
        headSha: run.headSha,
        workflows: ciFiles.some(isWorkflowFile),
        pullRunId: run.id,
      },
      now,
    )
    if (!joined.ok) await forgeTrouble(db, waits, now, joined.message)
    return
  }
  if (
    isLatePull(run) &&
    !(await isNewest(db, run, { pr, linked, repo }, now))
  ) {
    return
  }
  // From here a cancel comes too late, and only one pass gets this far.
  const merging = await movePull(
    db,
    run,
    { state: "merging", blockedOn: null },
    now,
  )
  if (!merging) return
  const result = await linked.forge.mergePullRequest(
    linked.repo,
    run.prNumber,
    run.headSha,
    // Everything else goes without that permission.
    {
      squashFirst: true,
      workflows: ciFiles.some(isWorkflowFile),
    },
  )
  if (!result.ok && result.code === "NO_WORKFLOWS") {
    await needsPermission(db, merging, now, PULL_RUN.notPermitted, {
      files: ciFiles.filter(isWorkflowFile),
    })
    return
  }
  if (!result.ok) {
    const transient =
      result.code === "UNAVAILABLE" || result.code === "RATE_LIMITED"
    const timed = now.getTime() - latest(timedFrom(run), movedAt).getTime()
    const limitMs = repo.checkMinutes * MINUTE
    if (transient && !isStuck(run) && timed <= limitMs) {
      await movePull(
        db,
        merging,
        { state: "checking", error: result.message },
        now,
      )
      return
    }
    const refusal = {
      name: PULL_RUN.refusal,
      url: null,
      step: null,
      error: result.said ?? result.message,
    }
    // A person knows already: nothing new to say, and nothing to count.
    if (isStuck(run) && (transient || sameAsLast(run, "forge", [refusal]))) {
      await movePull(
        db,
        merging,
        { state: "checking", blockedOn: run.blockedOn, checkingAt: now },
        now,
      )
      return
    }
    if (run.mergeBy === null) {
      // Something else may have been merged since it was looked at.
      const after = await look(db, run)
      if (after.ok && !after.pr.merged && after.pr.mergeable !== true) {
        await movePull(db, merging, { state: "checking", checkingAt: now }, now)
        return
      }
      const why = `${PULL_RUN.refusal}. ${refusal.error}`
      await end(db, merging, now, "stopped", why)
      return
    }
    // Often it came to conflict a moment ago: the next look tells.
    const failures = await failed(db, merging, now, "forge", [refusal], {
      code: result.code === "RULE" ? "forge_rule" : "unknown",
      said: refusal.error,
    })
    if (!failures) return
    await movePull(
      db,
      merging,
      { state: "checking", checkingAt: now, failures },
      now,
      PULL_RUN.refusal,
      refusal.error,
    )
    return
  }
  await end(db, merging, now, "merged", PULL_RUN.mergedInto(run.baseRef), {
    detail:
      run.mergeBy === null ? JUDGE.byRule : PULL_RUN.atRequest(run.mergeBy),
  })
  await settleMerged(db, run, now)
}

/**
 * What Kaido says of the workflow changes since the press, by all the pull
 * request changes there. Null: a person looks at them, whatever they are.
 */
async function judgeFixers(
  db: Db,
  run: PullRun,
  linked: Linked,
  files: ForgeFileChange[],
): Promise<Result<{ judged: Judged }> | null> {
  if (run.mergeBy === null || !run.protectedFiles.every(isCi)) return null
  const { judgeWorkflows } = await db.repo.findUniqueOrThrow({
    where: { id: run.repoId },
    select: { judgeWorkflows: true },
  })
  if (!judgeWorkflows) return null
  const change = { ...linked, base: run.baseRef, head: run.headSha }
  return judgeWorkflowChange(db, run.repoId, change, files)
}

/** Its batch was merged (lib/core/batches). */
export async function landedPull(
  db: Db,
  run: PullRun,
  detail: string,
  now: Date,
) {
  const into = PULL_RUN.mergedInto(run.baseRef)
  await end(db, run, now, "merged", into, { detail })
  await settleMerged(db, run, now)
}

/** As for any merge: fix runs that own it, and the list. */
async function settleMerged(db: Db, run: PullRun, now: Date) {
  await pullRequestMerged(db, { repoId: run.repoId, prNumber: run.prNumber })
  await markPullsStale(db, run.repoId, now)
}

/** The fix run whose branch it is goes first. The merge stays wanted. */
async function waitFor(
  db: Db,
  run: PullRun,
  fix: { id: string; number: number },
  conflicted: boolean,
  now: Date,
): Promise<void> {
  const known = run.heldById === fix.id
  const held = await movePull(
    db,
    run,
    {
      state: "checking",
      heldById: fix.id,
      // The time its checks may take starts when the fix run is done.
      checkingAt: now,
      conflicted: run.conflicted || conflicted,
      blockedOn: null,
      error: null,
      ...NOT_OUTSIDE,
    },
    now,
    known ? undefined : PULL_RUN.heldBy(fix.number),
  )
  // What its own session waited for is the fix run's now.
  if (held && run.outsideAt) await archive(db, held)
}

/**
 * The fix run has let go of the branch. What it pushed since the press is what
 * was asked for, but only where the run checked it and leaves it at that.
 */
async function takeOver(
  db: Db,
  run: PullRun,
  fixId: string,
  sha: string | null,
  linked: Linked,
  now: Date,
): Promise<void> {
  const fix = await db.fixRun.findUnique({ where: { id: fixId } })
  if (fix?.state === "pr_for_human") {
    const why = PULL_RUN.heldForPerson(fix.number, fix.outcome ?? "")
    await end(db, run, now, "stopped", why.trim())
    return
  }
  if (sha === null || (sha !== run.headSha && sha !== fix?.headSha)) {
    await end(db, run, now, "stopped", PULL_RUN.pushed)
    return
  }
  if (sha !== run.headSha && fix && fix.state !== "pr_open") {
    await end(db, run, now, "stopped", PULL_RUN.heldEnded(fix.number))
    return
  }
  let changes: string[] = []
  let asks: string | null = null
  if (sha !== run.headSha) {
    // The fix run takes whatever is on its branch for its own.
    const pushed = await onlyOurs(db, linked, {
      repoId: run.repoId,
      bases: [run.baseRef],
      from: run.headSha,
      to: sha,
    })
    if (
      !pushed.ok &&
      (pushed.code === "UNAVAILABLE" || pushed.code === "RATE_LIMITED")
    ) {
      return forgeTrouble(db, run, now, pushed.message)
    }
    if (!pushed.ok || !pushed.ours) {
      const why = pushed.ok ? PULL_RUN.pushed : PULL_RUN.unknownAuthors
      await end(db, run, now, "stopped", why)
      return
    }
    const ci = await ciChanged(linked, {
      base: run.baseRef,
      from: run.headSha,
      to: sha,
    })
    if (!ci.ok) {
      if (ci.code === "UNAVAILABLE" || ci.code === "RATE_LIMITED") {
        return forgeTrouble(db, run, now, ci.message)
      }
      await end(db, run, now, "stopped", PULL_RUN.tooLargeAdded)
      return
    }
    const repo = await db.repo.findUniqueOrThrow({ where: { id: run.repoId } })
    const range = { base: run.baseRef, head: sha }
    const scripts = await scriptsChanged(db, repo, linked, range, ci.changes)
    if (!scripts.ok) return forgeTrouble(db, run, now, scripts.message)
    changes = [...ci.files, ...(scripts.found?.files ?? [])]
    asks = scripts.found && WORKFLOW_JUDGE.asks(scripts.found.why)
  }
  await movePull(
    db,
    run,
    {
      heldById: null,
      headSha: sha,
      checkingAt: now,
      // Nobody saw these: they take another press.
      ...(changes.length > 0
        ? changedToo(run, changes, fix?.mergeNote ?? null, asks)
        : {}),
    },
    now,
    fix ? PULL_RUN.heldDone(fix.number) : undefined,
    undefined,
    sha === run.headSha ? undefined : { added: true },
  )
}

/**
 * A merge that waits for a permission: is it there by now? Then the run goes on
 * where it stopped, without another press. Null: not in this pass.
 */
async function permitted(
  db: Db,
  run: PullRun,
  { push }: Stuck,
  linked: Linked,
  now: Date,
): Promise<PullRun | null> {
  const { connectionId } = await db.repo.findUniqueOrThrow({
    where: { id: run.repoId },
    select: { connectionId: true },
  })
  const grant = await refreshGrant(db, connectionId, now)
  if (!grant.ok || !grant.workflows) {
    // Looked at: not again for a while.
    await movePull(db, run, { error: null }, now)
    return null
  }
  // The last look before the push: a stop or another write wins over it.
  const claimed = await movePull(db, run, {}, now)
  if (!claimed) return null
  if (push) {
    const moved = await linked.forge.advanceBranch(
      linked.repo,
      run.headRef,
      push.sha,
      { workflows: true },
    )
    if (!moved.ok) {
      const { code } = moved
      if (code === "UNAVAILABLE" || code === "RATE_LIMITED") {
        await forgeTrouble(db, claimed, now, moved.message)
      } else if (code !== "NO_WORKFLOWS") {
        await end(db, claimed, now, "stopped", PULL_RUN.refusedPush)
      }
      return null
    }
  }
  const goesOn = await movePull(
    db,
    claimed,
    {
      blockedOn: null,
      stuck: Prisma.DbNull,
      error: null,
      ...(push
        ? {
            headSha: push.sha,
            checkingAt: now,
            ...changedToo(run, push.files, run.note),
          }
        : // Its checks have been there for a while.
          { checkingAt: new Date(now.getTime() - CI_SETTLE_MS) }),
    },
    now,
    push ? COMMITS_ADDED : PULL_RUN.permitted,
    push?.sha.slice(0, 7),
  )
  // Checks start at the push.
  return push ? null : goesOn
}

/** Whether Kaido may bring the base branch into this one. */
async function mayUpdate(
  { forge, repo: name }: Linked,
  pr: ForgePullRequestState,
  repo: Repo,
): Promise<Result<{ may: boolean }>> {
  if (!repo.fixingEnabled || !pr.ownBranch) return ok({ may: false })
  const listed = await forge.listOpenPullRequests(name)
  return listed.ok ? ok({ may: !sharedHead(pr.head, repo, listed) }) : listed
}

/** Whether its base branch has what its checks did not run on. */
async function isBehind({ forge, repo }: Linked, run: PullRun) {
  const newer = await forge.commitsSince(repo, run.headSha, run.baseRef)
  // Too many to list are some.
  if (!newer.ok && newer.code !== "TOO_LARGE") return newer
  return ok({ behind: !newer.ok || newer.commits.length > 0 })
}

/**
 * A merge that is still asked for, whose checks were not done in time: once
 * they are, it goes on where it stopped, one at a time for each base branch
 * (`fix/late.ts`). Null: it waits on, and says for what.
 */
async function goOnLate(
  db: Db,
  run: PullRun,
  {
    pr,
    linked,
    verdict,
    failing,
    repo,
  }: {
    pr: ForgePullRequestState
    linked: Linked
    verdict: ReturnType<typeof judge>
    failing: ForgeCheckRun[]
    repo: Repo
  },
  now: Date,
): Promise<PullRun | null> {
  const stays = async (blockedOn: string, turn = false) => {
    const awaits = turn ? { head: run.headSha, names: [], turn } : Prisma.DbNull
    await movePull(
      db,
      run,
      { error: null, blockedOn, awaits },
      now,
      turn && !waitsForTurn(run) ? MACHINE.turn : undefined,
    )
    return null
  }
  if (verdict === "pending") {
    const told = timelineOf(run).findLast((e) => e.event === PULL_RUN.needsYou)
    return stays(told?.detail ?? PULL_RUN.noResult)
  }
  if (verdict === "failed" && !goesBack(run, pr, repo, failing)) {
    return stays(
      pr.mergeable === false ? PULL_RUN.stillConflicts : PULL_RUN.stillRed,
    )
  }
  if (!repo.batching) {
    if (verdict !== "failed") {
      const at = await isBehind(linked, run)
      const update = at.ok && at.behind ? await mayUpdate(linked, pr, repo) : at
      if (!update.ok) {
        await forgeTrouble(db, run, now, update.message)
        return null
      }
      if ("may" in update && !update.may) {
        return stays(PULL_RUN.olderCode(run.baseRef))
      }
    }
    const lane = { repoId: run.repoId, branch: run.baseRef }
    if (await lateUnderWay(db, lane, now)) return stays(MACHINE.turn, true)
  }
  return movePull(
    db,
    run,
    {
      blockedOn: null,
      stuck: Prisma.DbNull,
      awaits: Prisma.DbNull,
      error: null,
    },
    now,
    MACHINE.again,
  )
}

/**
 * A late one merges only as it was tested on the newest base branch: else that
 * is brought in, and its checks run again. The press still holds where the pull
 * request changes the protected files just as before. False: not in this pass.
 */
async function isNewest(
  db: Db,
  run: PullRun,
  {
    pr,
    linked,
    repo,
  }: { pr: ForgePullRequestState; linked: Linked; repo: Repo },
  now: Date,
): Promise<boolean> {
  const at = await isBehind(linked, run)
  if (!at.ok) {
    await forgeTrouble(db, run, now, at.message)
    return false
  }
  if (!at.behind) return true
  const base = run.baseRef
  const since = eventAt(run, PULL_RUN.asked)
  const updates = timelineOf(run).filter(
    (e) => e.event === MACHINE.updated && (!since || new Date(e.at) > since),
  )
  if (updates.length >= UPDATES_MAX) {
    await end(db, run, now, "stopped", CHECKS.keepsMoving(base))
    return false
  }
  const update = await mayUpdate(linked, pr, repo)
  if (!update.ok) {
    await forgeTrouble(db, run, now, update.message)
    return false
  }
  if (!update.may) {
    const stuck = { code: "late" as const }
    await needsPerson(db, run, now, PULL_RUN.olderCode(base), { stuck })
    return false
  }
  const before = await linked.forge.compare(linked.repo, base, run.headSha)
  if (
    !before.ok &&
    (before.code === "UNAVAILABLE" || before.code === "RATE_LIMITED")
  ) {
    await forgeTrouble(db, run, now, before.message)
    return false
  }
  // The last look before the push: a stop or another write wins over it.
  const claimed = await movePull(db, run, {}, now)
  if (!claimed) return false
  const brought = await linked.forge.mergeBranch(
    linked.repo,
    { into: run.headRef, from: base },
    // For what the base branch has already.
    { workflows: true },
  )
  if (!brought.ok && brought.code === "NO_WORKFLOWS") {
    await needsPermission(db, claimed, now, PULL_RUN.notPermittedUpdate, {
      update: true,
    })
    return false
  }
  if (!brought.ok) {
    // It came to conflict a moment ago: the next look tells.
    if (["UNAVAILABLE", "RATE_LIMITED", "CONFLICT"].includes(brought.code)) {
      await forgeTrouble(db, claimed, now, brought.message)
    } else {
      await end(db, claimed, now, "stopped", PULL_RUN.olderCode(base))
    }
    return false
  }
  if (brought.sha) {
    // Somebody may have pushed since the look: that would be in it too.
    const added = await onlyOurs(db, linked, {
      repoId: run.repoId,
      bases: [base],
      from: run.headSha,
      to: brought.sha,
    })
    if (!added.ok || !added.ours) {
      const why = added.ok ? PULL_RUN.pushed : PULL_RUN.unknownAuthors
      await end(db, claimed, now, "stopped", why)
      return false
    }
  }
  let others: string[] = []
  if (brought.sha) {
    const after = await linked.forge.compare(linked.repo, base, brought.sha)
    if (!before.ok || !after.ok) {
      await end(db, claimed, now, "stopped", PULL_RUN.notCompared(base))
      return false
    }
    const isProtected = picomatch(protectedFor(repo), { dot: true })
    others = changedOtherwise(before, after, (file) => isProtected(file))
  }
  await movePull(
    db,
    claimed,
    {
      state: "checking",
      headSha: brought.sha ?? run.headSha,
      // Nobody saw these like this: they take another press.
      ...(others.length > 0
        ? { protectedFiles: others, protectedWhy: PULL_RUN.otherNow(base) }
        : {}),
      checkingAt: now,
      blockedOn: null,
      error: null,
    },
    now,
    MACHINE.updated,
    base,
  )
  return false
}

/**
 * Whether the checks of as many others as may be are running again after a
 * commit of Kaido's. One that waits for a person or a session holds up nobody.
 */
async function restartsAreFull(db: Db, run: PullRun): Promise<boolean> {
  const others = await db.pullRun.findMany({
    where: {
      repoId: run.repoId,
      id: { not: run.id },
      state: "checking",
      blockedOn: null,
      outsideAt: null,
      heldById: null,
    },
    select: { headSha: true, timeline: true },
  })
  const again = others.filter((other) =>
    timelineOf(other).some(({ restarted }) => restarted?.to === other.headSha),
  )
  return again.length >= RESTARTS_AT_ONCE
}

/**
 * Whether this is a release whose checks the forge holds, as its own token
 * opened it (./release). Where none run on others either, there are none to
 * start.
 */
async function holdsChecks(
  { forge, repo }: Linked,
  run: PullRun,
): Promise<Result<{ held: boolean }>> {
  if (run.headSha !== run.startSha) return ok({ held: false })
  const read = await forge.readPullFiles(repo, run.prNumber)
  if (!read.ok) return read
  if (!onlyReleases(read.files)) return ok({ held: false })
  const history = await forge.readCheckHistory(repo, {
    number: run.prNumber,
    base: run.baseRef,
    except: run.headSha,
  })
  if (!history.ok) return history
  return ok({ held: (usualChecks(history) ?? []).length > 0 })
}

/**
 * Its checks were cancelled, which is nobody's failure, or never started
 * (`held`): a commit without changes runs them. The App may not run a job by
 * itself.
 */
async function rerunChecks(
  db: Db,
  run: PullRun,
  {
    pr,
    linked,
    repo,
    held = false,
  }: {
    pr: ForgePullRequestState
    linked: Linked
    repo: Repo
    held?: boolean
  },
  now: Date,
): Promise<void> {
  const givesUp = async (from: PullRun) => {
    const why = held ? PULL_RUN.notStarted : PULL_RUN.keepsCancelled(run.merge)
    const stuck = { code: "late" as const }
    if (run.merge) await needsPerson(db, from, now, why, { stuck })
    else await end(db, from, now, "stopped", why)
  }
  const since = eventAt(run, PULL_RUN.asked)
  if (
    !pr.ownBranch ||
    !repo.fixingEnabled ||
    restartsOf(run, PULL_RUN.restarted, since) >= RESTARTS_MAX
  ) {
    return givesUp(run)
  }
  // With batching the slow ones run on a batch, and one in line is done here.
  if (!repo.batching && (await restartsAreFull(db, run))) {
    // Written at each look, so that others get their turn (`watchPullChecks`).
    await movePull(db, run, { error: null }, now)
    return
  }
  const listed = await linked.forge.listOpenPullRequests(linked.repo)
  if (!listed.ok) return forgeTrouble(db, run, now, listed.message)
  if (sharedHead(run.headRef, repo, listed)) return givesUp(run)
  // The last look before the push: a stop or another write wins over it.
  const claimed = await movePull(db, run, {}, now)
  if (!claimed) return
  const pushed = await linked.forge.pushEmpty(
    linked.repo,
    run.headRef,
    run.headSha,
    held ? PULL_RUN.startMessage : PULL_RUN.restartMessage,
  )
  if (!pushed.ok) {
    return pushed.code === "UNAVAILABLE" || pushed.code === "RATE_LIMITED"
      ? forgeTrouble(db, claimed, now, pushed.message)
      : givesUp(claimed)
  }
  await movePull(
    db,
    claimed,
    {
      headSha: pushed.sha,
      checkingAt: now,
      // It counts as a try, so that the rule does not do this without end.
      worked: true,
      awaits: Prisma.DbNull,
      error: null,
    },
    now,
    held ? PULL_RUN.startedHeld : PULL_RUN.restarted,
    pushed.sha.slice(0, 7),
    { restarted: { from: run.headSha, to: pushed.sha } },
  )
}

/** After a push, or while a press waits: did it get green? */
async function check(db: Db, current: PullRun, now: Date): Promise<void> {
  let run = current
  const claimed = run.merge
    ? await fixClaim(db, run.repoId, {
        number: run.prNumber,
        head: run.headRef,
      })
    : null
  // Until the fix run is done with its branch, its head is not looked at, and
  // what was asked in the chat waits too.
  const waits = claimed !== null || run.heldById !== null
  // Written while its session ended: that comes before the merge.
  const [unheard] = await unheardOf(db, run.id)
  if (unheard && run.state === "checking" && !waits) {
    const by = unheard.authorName ?? run.askedBy ?? ""
    const queued = await queueAgain(db, run, by, now)
    if (queued.ok) await wakeRepo(db, run.repoId, "asked in the chat")
    return
  }
  const seen = await look(db, run)
  if (!seen.ok) return forgeTrouble(db, run, now, seen.message)
  const { pr, linked, sha } = seen
  if (pr.merged) {
    await end(db, run, now, "merged", PULL_RUN.mergedByOther)
    await settleMerged(db, run, now)
    return
  }
  const at = { pr, linked, sha: waits ? run.headSha : sha }
  if (await overtaken(db, run, now, at, {})) return
  if (claimed) {
    return waitFor(db, run, claimed, pr.mergeable === false, now)
  }
  if (run.heldById) return takeOver(db, run, run.heldById, sha, linked, now)
  const repo = await db.repo.findUniqueOrThrow({ where: { id: run.repoId } })
  const stuck = stuckOf(run)
  // Without the repository's switch the permission would not help the merge.
  if (
    stuck?.code === "permission" &&
    (stuck.push || stuck.update || repo.mergeWorkflows)
  ) {
    const goesOn = await permitted(db, run, stuck, linked, now)
    if (!goesOn) return
    run = goesOn
  }
  const since = run.checkingAt ?? run.createdAt
  const waited = now.getTime() - since.getTime()
  const checks = await failingOn(db, linked, run)
  if (!checks.ok) return forgeTrouble(db, run, now, checks.message)
  if (checks.batch.stop) {
    await end(db, run, now, "stopped", checks.batch.stop)
    return
  }
  const before = await checksBefore(db, linked, run)
  if (!before.ok) return forgeTrouble(db, run, now, before.message)
  // What a person accepted holds for the change they saw, not the fixer's.
  const own = run.headSha === run.startSha
  const accepted = [
    ...(isAsItBegan(run) ? run.acceptedChecks : []),
    ...timelineOf(run).flatMap(({ without }) =>
      without?.head === run.headSha ? without.names : [],
    ),
  ]
  let usual: string[] | null = []
  let ranOn = [...before.commits, run.startSha]
  if (
    !own &&
    repo.requiredChecks.length === 0 &&
    (run.conflicted || before.names.length === 0)
  ) {
    // With conflicts no checks run, so the commit it started from does not say
    // which should.
    const history = await linked.forge.readCheckHistory(linked.repo, {
      number: run.prNumber,
      base: run.baseRef,
      except: run.headSha,
    })
    if (!history.ok) return forgeTrouble(db, run, now, history.message)
    usual = usualChecks(history)
    ranOn = [...ranOn, ...(history.commits ?? [])]
  }
  // What the repository's settings name is a person's to change.
  const named = [...repo.requiredChecks, ...checks.skipped]
  let expected = [
    ...new Set([...named, ...before.names, ...(usual ?? [])]),
  ].filter((name) => !accepted.includes(name))
  // Before any is found to be gone: some checks did run before.
  const expectsNone = expected.length === 0
  const absent = (names: string[]) =>
    names.filter((name) => !checks.runs.some((row) => row.name === name))
  const unseen = absent(expected).filter((name) => !named.includes(name))
  if (
    unseen.length > 0 &&
    pr.mergeable === true &&
    checks.failing.length === 0 &&
    waited >= CI_SETTLE_MS
  ) {
    const found = await goneChecks(linked, {
      base: run.baseRef,
      head: run.headSha,
      absent: unseen,
      ran: checks.runs.map(({ name }) => name),
      earlier: ranOn,
      // `finishMerge` asks for another press where they changed after it.
      reviewed: run.mergeBy !== null,
    })
    if (!found.ok) return forgeTrouble(db, run, now, found.message)
    expected = expected.filter((name) => !found.gone.includes(name))
  }
  let held = absent(before.held).filter((name) => !accepted.includes(name))
  let verdict = judge(checks.runs, expected, waited)
  // The forge needs a moment after a push to work out the conflicts.
  if (pr.mergeable === false && waited >= CI_SETTLE_MS) verdict = "failed"
  else if (checks.batch.failed.length > 0) verdict = "failed"
  else if (pr.mergeable !== true && verdict !== "failed") verdict = "pending"
  if (pr.mergeable === true) {
    // Later ones are new: the base branch moved on.
    const failures = withSolved(run, verdict === "passed")
    const noted = failures ? await movePull(db, run, { failures }, now) : run
    if (!noted) return
    run = noted
  }
  // On its own commit the bot says again what it waits for, and a new title
  // comes a moment after the push.
  const rebased = eventAt(run, PULL_RUN.rebasedByBot)
  const onBots =
    rebased !== null &&
    [COMMITS_ADDED, PULL_RUN.restarted].every(
      (event) => rebased >= (eventAt(run, event) ?? rebased),
    )
  if (
    onBots &&
    verdict !== "failed" &&
    (held.length > 0 || waited < CI_SETTLE_MS)
  ) {
    verdict = "pending"
  }

  // The update has to get older, and nothing else is left to wait for.
  const open = checks.runs.filter(({ state }) => state === "pending")
  const says = open.map(({ name }) => name)
  const rests = onlyHeld(says) ? says : onBots || open.length > 0 ? [] : held
  let until: Date | null = null
  if (
    run.merge &&
    rests.length > 0 &&
    checks.failing.length === 0 &&
    absent(expected).length === 0 &&
    waited >= CI_SETTLE_MS &&
    !waitsOutside(run) &&
    (!stuck || stuck.code === "late")
  ) {
    until = restsUntil(run, now)
    if (!until) {
      const age = await oldEnoughAt(db, linked, {
        repo,
        run,
        pr,
        waits: rests,
        changedAt: changedAt(run),
      })
      if (!age.ok) return forgeTrouble(db, run, now, age.message)
      until = age.until
    }
    if (until && until > now) {
      // Conflicts are left for then: the base branch moves on until that.
      const first = restsUntil(run, now) === null
      await movePull(
        db,
        run,
        {
          error: null,
          blockedOn: null,
          stuck: Prisma.DbNull,
          awaits: {
            head: run.headSha,
            names: held,
            until: until.toISOString(),
          },
        },
        now,
        ...(first ? [PULL_RUN.rests, PULL_RUN.restsUntil(until)] : []),
      )
      return
    }
    // It is over. Where the bot can still say so itself, that is waited for.
    if (until) held = []
  }

  if (
    verdict === "pending" &&
    pr.mergeable === true &&
    waited >= CI_SETTLE_MS &&
    !isStuck(run) &&
    // Its session has a branch of its own, and runs them again there.
    !waitsOutside(run) &&
    onlyStopped(checks.runs)
  ) {
    return rerunChecks(db, run, { pr, linked, repo }, now)
  }

  if (
    checks.none &&
    !run.merge &&
    pr.mergeable === true &&
    waited >= CI_SETTLE_MS
  ) {
    const found = await holdsChecks(linked, run)
    if (!found.ok) return forgeTrouble(db, run, now, found.message)
    if (found.held) {
      return rerunChecks(db, run, { pr, linked, repo, held: true }, now)
    }
  }

  if (waitsOutside(run)) {
    // Not what a bot says of an update's age: no job that runs again.
    const jobs = checks.runs.filter(({ name }) => !saidByBot(name))
    const waitsFor = expected.filter((name) => !saidByBot(name))
    const running = jobs.some(isUnderWay)
    const conflicts = pr.mergeable === false
    // One that failed before the others are done says nothing yet of them.
    const seen: Seen =
      pr.mergeable === true &&
      verdict !== "failed" &&
      judge(jobs, waitsFor, waited) === "passed"
        ? { state: "passed" }
        : (verdict === "failed" && (conflicts || !running)) ||
            (!conflicts && onlyStopped(jobs))
          ? {
              state: "failed",
              checks: await whatFails(
                linked,
                checks.failing,
                conflicts ? run.baseRef : null,
              ),
              since: true,
            }
          : { state: "pending" }
    const judged = await watchOutside(db, run, now, seen, repo.fixingEnabled)
    // What is left to wait for counts from now, so not in this look.
    if (!judged || verdict === "pending") return
    run = judged
  }
  // Refused again since a person was told.
  const refused =
    failuresOf(run).at(-1)?.kind === "forge" &&
    since > (eventAt(run, PULL_RUN.needsYou) ?? since)
  if (stuck?.code === "late") {
    const goesOn = await goOnLate(
      db,
      run,
      { pr, linked, verdict, failing: checks.failing, repo },
      now,
    )
    if (!goesOn) return
    run = goesOn
  } else if (
    isStuck(run) &&
    (verdict === "failed" ||
      verdict === "pending" ||
      (refused && waited < REFUSED_EVERY_MS))
  ) {
    // Looked at: not again for a while.
    await movePull(db, run, { error: null }, now)
    return
  }
  const missing = [...new Set([...absent(expected), ...held])]
  const queued = pullWaitsForMachine(run)
  const limitMs = repo.checkMinutes * MINUTE
  const time = checkTime(checks.runs, {
    // Queued at the last look: the time starts when that is over.
    since: queued ? now : latest(timedFrom(run), checks.readyAt, until),
    now,
    limitMs,
  })
  // The repository's required checks are not a press's to waive.
  const missingChecks = missing.filter(
    (name) => !repo.requiredChecks.includes(name),
  )
  // One that is missing can need a job that is queued.
  if (verdict === "pending" && allQueued(checks.runs, [])) {
    if (waited >= MAX_QUEUE_MS) {
      // One that never shows would keep a merge asked for without end.
      const stays = run.merge && missing.length === 0
      const why = PULL_RUN.noMachine(stays)
      const stuck = { code: "late" as const }
      if (stays) await needsPerson(db, run, now, why, { stuck })
      else await end(db, run, now, "stopped", why, { missingChecks })
      return
    }
    // Written at each look, so that others get their turn (`watchPullChecks`).
    await movePull(
      db,
      run,
      {
        error: null,
        awaits: { head: run.headSha, names: missing, queued: true },
      },
      now,
      queued ? undefined : MACHINE.waits,
    )
    return
  }
  if (queued) {
    const goesOn = await movePull(
      db,
      run,
      { awaits: { head: run.headSha, names: missing } },
      now,
      MACHINE.over,
    )
    if (!goesOn) return
    run = goesOn
  }
  if (verdict === "failed") {
    // What a press asks for stays asked: the fixer gets it green again. A
    // verdict has no press behind it: failing checks are a person's then.
    if (goesBack(run, pr, repo, checks.failing)) {
      const conflicts = pr.mergeable === false
      const more = checks.runs.some(isUnderWay)
      if (!conflicts && more && waited < ALL_CHECKS_MS) return
      const wrong = await whatFails(
        linked,
        checks.failing,
        conflicts ? run.baseRef : null,
      )
      const failures = await failed(db, run, now, "code", wrong)
      if (!failures) return
      const queued = await movePull(
        db,
        run,
        { ...FROM_THE_START, failures },
        now,
        PULL_RUN.toFixer,
        wrong.map((row) => `${row.name} ${row.url ?? ""}`.trim()).join(", "),
      )
      if (queued) await wakeRepo(db, run.repoId, "pull request to fix")
      return
    }
    const links = checks.failing
      .map((row) => `${oneLine(row.name, 100)} ${row.url ?? ""}`.trim())
      .join(", ")
    const why = checks.failing.length
      ? PULL_RUN.stillRed
      : PULL_RUN.stillConflicts
    await end(db, run, now, "stopped", why, { detail: links || why })
    return
  }
  if (verdict === "pending") {
    if (time.late.length > 0 || now.getTime() - +time.movedAt > limitMs) {
      if (run.merge && missing.length === 0) {
        // Still asked: it goes on once they are done.
        const stuck = { code: "late" as const }
        return needsPerson(db, run, now, PULL_RUN.noResult, { stuck })
      }
      const why = missing.length
        ? PULL_RUN.missing(oneLine(missing.join(", ")))
        : PULL_RUN.noResult
      await end(db, run, now, "stopped", why, { missingChecks })
      return
    }
    // For the card: what is still to show, on this commit.
    const awaits = {
      head: run.headSha,
      names: missing,
    }
    const same = isDeepStrictEqual(run.awaits, awaits)
    if (run.error || !same) {
      await movePull(db, run, { error: null, awaits }, now)
    }
    return
  }
  if (held.length > 0) {
    // Nobody will say on this commit that the wait is over.
    const why = PULL_RUN.botWaits(oneLine(held.join(", ")))
    await end(db, run, now, "stopped", why, { missingChecks: held })
    return
  }
  if (
    !run.merge &&
    run.judging &&
    verdict === "passed" &&
    eventAt(run, PULL_RUN.startedHeld)
  ) {
    // Green now, so a session judges it.
    const queued = await movePull(db, run, { ...FROM_THE_START }, now)
    if (queued) await wakeRepo(db, run.repoId, "pull request to judge")
    return
  }
  if (!run.merge) {
    await end(
      db,
      run,
      now,
      "passed",
      verdict === "none" ? PULL_RUN.noChecks : PULL_RUN.green,
    )
    return
  }
  // No checks is not green: a person decides that, or what was merged before
  // had none either. A verdict decides neither.
  const bare =
    run.mergeBy !== null &&
    (own ? run.acceptNoChecks : usual !== null && expectsNone)
  if (verdict === "none" && !bare) {
    await end(db, run, now, "stopped", PULL_RUN.noChecksMerge)
    return
  }
  if (usual === null) {
    await end(db, run, now, "stopped", PULL_RUN.unknownChecks)
    return
  }
  if (run.mergeBy === null) {
    const may = await whyPerson(db, run, linked)
    if (!may.ok) return forgeTrouble(db, run, now, may.message)
    if (may.why) {
      await end(db, run, now, "stopped", may.why)
      return
    }
  }
  await finishMerge(db, run, { pr, linked, movedAt: time.movedAt }, now)
}

/**
 * Runs that wait for an issue their session filed: a merge that was asked for,
 * and one that is over. Once that is solved and live, the fixer starts again.
 */
export async function endPullWaits(db: Db, now: Date): Promise<void> {
  const runs = await db.pullRun.findMany({
    where: { waitingForIssueId: { not: null } },
    orderBy: { createdAt: "asc" },
    take: 100,
  })
  for (const run of runs) {
    const issueId = run.waitingForIssueId!
    const found = await standingOf(db, issueId)
    const wait = await db.fixerFinding.findFirst({
      where: { pullRunId: run.id, waitedAt: { not: null } },
      orderBy: { waitedAt: "desc" },
      select: { waitedAt: true },
    })
    const long =
      now.getTime() - (wait?.waitedAt ?? run.createdAt).getTime() >=
      MAX_ISSUE_WAIT_MS
    if (found?.standing === "waiting" && !long) continue
    // What is left there is a step that a person does: the change is merged.
    const step = found?.standing === "merged"
    const solved = found?.standing === "live" || step
    const why = solved
      ? FINDING[step ? "isMerged" : "filedAs"](
          await nameOf(db, found!.issue, run.orgId),
        )
      : found?.standing === "waiting"
        ? FINDING.tooLong
        : FINDING.closed
    const over = isOver(run.state)
    const done = await movePull(
      db,
      run,
      solved && !over ? { ...FROM_THE_START } : { waitingForIssueId: null },
      now,
      // Without a solution it is a person's, as any other that asks.
      solved ? FINDING.over : PULL_RUN.needsYou,
      why,
    )
    if (!done || !solved) continue
    if (over) await runAgain(db, done, why, now)
    await wakeRepo(db, run.repoId, "what stopped it is solved")
  }
}

/** A new run where one is over. `start` looks whether it is still due. */
async function runAgain(db: Db, run: PullRun, why: string, now: Date) {
  const later = await db.pullRun.count({
    where: {
      repoId: run.repoId,
      prNumber: run.prNumber,
      createdAt: { gt: run.createdAt },
    },
  })
  if (later > 0) return
  await db.pullRun.createMany({
    skipDuplicates: true,
    data: {
      orgId: run.orgId,
      repoId: run.repoId,
      prNumber: run.prNumber,
      activeKey: activeKey(run.repoId, run.prNumber),
      title: run.title,
      headRef: run.headRef,
      baseRef: run.baseRef,
      trigger: run.trigger === "merge" ? "button" : run.trigger,
      askedBy: run.askedBy,
      judging: run.judging,
      startSha: run.headSha,
      headSha: run.headSha,
      createdAt: now,
      updatedAt: now,
      timeline: [{ at: now.toISOString(), event: FINDING.over, detail: why }],
    },
  })
}

type Pass = { session?: boolean; choice?: Choice }

/** Moves one run one step. */
export async function advancePull(
  db: Db,
  run: PullRun,
  now: Date,
  pass: Pass = {},
): Promise<void> {
  if (isOver(run.state) || (await pullIsHeld(db, run))) return
  switch (run.state) {
    case "queued":
    case "starting":
      return start(db, run, now, pass)
    case "running":
    case "blocked":
      // First what the session said: once it is done, that is kept.
      await watch(db, run, now)
      return watchPull(db, run.id, now)
    case "checking":
      return check(db, run, now)
    case "merging":
      // Left there by a pass that did not finish.
      if (now.getTime() - run.updatedAt.getTime() < 2 * MINUTE) return
      return check(db, run, now)
    default:
      return
  }
}

/** Those of a repository that waited for the permission it has now. */
export async function goOnPermitted(
  db: Db,
  repoId: string,
  now: Date,
): Promise<void> {
  const runs = await db.pullRun.findMany({
    where: { repoId, state: "checking", blockedOn: { not: null } },
    orderBy: { createdAt: "asc" },
  })
  for (const run of runs) {
    if (stuckOf(run)?.code === "permission") await advancePull(db, run, now)
  }
}
