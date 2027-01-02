import { NOT_OUTSIDE } from "@/lib/core/fix/waits"
import { wordProblems } from "@/lib/core/cards/words"
import { saidBefore } from "@/lib/core/chat/messages"
import { heardReply } from "@/lib/core/chat/session"
import { fail as refused, type Result } from "@kaperkunde/next-kit"
import picomatch from "picomatch"

import {
  branchToLookFor,
  type FixerPoll,
  type FixerStatus,
} from "@/lib/core/contracts/fixer"
import type {
  ForgeAdapter,
  ForgeCheckRun,
  ForgeFileChange,
  ForgePullRequest,
  RepoName,
} from "@/lib/core/contracts/forge"
import { forgeFor } from "@/lib/core/forge"
import { withIssueLock } from "@/lib/core/issues/lock"
import { fromPrivateRepo, hiddenFrom } from "@/lib/core/issues/private-words"
import { onlyOurs } from "@/lib/core/pulls/authors"
import { whatFails } from "@/lib/core/pulls/failures"
import { isCi, isWorkflowFile } from "@/lib/core/pulls/block"
import { readHold } from "@/lib/core/pulls/hold"
import { askForTools } from "@/lib/core/pcp/access"
import { isAttached, sameRepo, type ReadRepo } from "@/lib/core/repos/reads"
import { heardOn, type Requester } from "@/lib/core/trust/evaluate"
import {
  handToPerson,
  lostWords,
  stillTrusted,
  type Lost,
} from "@/lib/core/trust/recheck"
import {
  entryOf,
  forgetVerdict,
  joinLine,
  ownChecks,
  verdictOn,
  type Batching,
} from "@/lib/core/batches/line"
import type { Db } from "@/lib/db"
import { ACCESS } from "@/lib/strings/access"
import { BATCH } from "@/lib/strings/batches"
import type { FixRun } from "@/lib/generated/prisma/client"
import {
  ABANDON,
  BY_MESSAGE,
  CHECKS,
  COMMENTS,
  EMPTY_REPO,
  INSTRUCTIONS,
  LEFT,
  LIMIT,
  MACHINE,
  OUTSIDE,
  PERMISSION,
  RESUME,
  RETRY,
  RUNS,
  WAIT,
  WORKFLOW_JUDGE,
} from "@/lib/strings/fix"
import { PULL_RUN } from "@/lib/strings/pulls"
import { FINDING, HANDOVER, RELEASE } from "@/lib/strings/findings"
import { FIXERS } from "@/lib/strings/fixers"
import { READS } from "@/lib/strings/reads"
import { HOLD_WORDS, TRY_AGAIN } from "@/lib/strings/state"
import { PROTECTED_WORKFLOWS, trustNotes } from "@/lib/strings/trust"

import {
  noteAccess,
  noteStart,
  readNeededTools,
  type AccessAnswer,
} from "./access"
import { cancelAccess } from "./access-open"
import {
  ABANDON_MARK,
  askedBefore,
  plain,
  readAbandon,
  readSaid,
  type Abandoned,
} from "./abandon"
import { ASK_MARK, ASK_RULES, ISSUE_ASKS, splitForm } from "./ask"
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
} from "./ask-call"
import { oneLine } from "./claude-sessions"
import {
  claimForTask,
  deliverWaiting,
  forgetDelivery,
  lastSent,
  markFailed,
  markSent,
  sendWaiting,
  taskComments,
  unsentComments,
} from "./comments"
import {
  CONFIDENTIAL_WORDS,
  endReproducing,
  tellConfidential,
} from "./confidential"
import {
  currentFailure,
  earlierFailures,
  readFailures,
  type FailedCheck,
} from "./failures"
import { tellChange } from "./changed"
import { goingOnWithout, namesPrivate } from "./companion"
import {
  apart,
  issueToWaitFor,
  keepFindings,
  privateHere,
  toldLine,
} from "./findings"
import {
  chooseFixer,
  environmentAt,
  takenElsewhere,
  type Choice,
} from "./choose"
import { readyBase } from "./empty-repo"
import {
  emptyOf,
  endedEmpty,
  leftByCut,
  spentIn,
  whyEmpty,
  whyNoneLeft,
} from "./elsewhere"
import { endSession, stopSession } from "./left-session"
import { readLost } from "./lost-turn"
import {
  didNotStart,
  MAX_ATTEMPTS,
  modelOf,
  noteModel,
  outOfTries,
} from "./ran-on"
import { fixerById, fixerIdOf, fixerOf } from "./fixer"
import { pullRequestMerged } from "./hooks"
import { buildWords, otherWork } from "./inflight"
import {
  releasedFor,
  solvedFor,
  solvedIssue,
  stepLeft,
  waitForIssue,
  waitForNamed,
} from "./issue-wait"
import { changeableIn, hiddenFromAny, readsForFix, type Paired } from "./paired"
import {
  mergeCommitOf,
  pullWaitedFor,
  pullWords,
  waitForHanded,
  waitForPull,
} from "./pull-wait"
import { leftOutOf, noteLeftOut } from "./keyless"
import {
  endedOnLimit,
  onlyRecorded,
  limitInError,
  recordedLimit,
  saysLimit,
  wentOnAlone,
} from "./limit"
import {
  allQueued,
  checkTime,
  lacks,
  latest,
  MAX_QUEUE_MS,
  waitsForMachine,
  waitsForPermission,
} from "./free-machine"
import { leftBefore } from "./rest"
import { onlyStopped, RESTARTS_MAX, restartsOf } from "./restart"
import { BLOCKED, isLate, lateUnderWay, UPDATES_MAX } from "./late"
import { inert, noteSection, readNote } from "./note"
import {
  afterLook,
  knownFailure,
  LOOK_EVERY_MS,
  failedSetup,
  lookAtMain,
  lookAtPull,
  outsideRules,
  outsideUrl,
  readOutside,
  rerunsIn,
  wokenFor,
  startWait,
  type Seen,
} from "./outside"
import {
  blockedWords,
  handedOver,
  handoverNote,
  moveNote,
  readHandover,
} from "./handover"
import { evidenceFor } from "./evidence"
import {
  answerMessage,
  kindsOf,
  MESSAGES_MAX,
  readMessageCall,
  type MessageCall,
} from "./message-call"
import { lastAsked, timesAsked } from "./message-turns"
import { logsFor } from "./log-call"
import { findingNeedsPerson, untrustedNeedsPerson } from "./origin"
import { onPermission } from "./permission"
import { resumeRun, wakeRepo } from "./queue"
import { readQuiet, saidAfter } from "./quiet"
import { keptTest, readReproduction } from "./reproduce"
import {
  failed,
  isRepeat,
  mayNotReturn,
  PUSHED,
  returnsOf,
  staysForPerson,
  tookOver,
  untold,
} from "./returns"
import { readProtectedWhy } from "./protected"
import { judgeScripts, judgeWorkflowChange } from "./workflow-judge"
import { keyAgain, nextKeyCall } from "./run-key"
import { noteTurnEnd } from "./session-reach"
import { hasSessionTools } from "./session-tools"
import { archiveSession, settle } from "./settle"
import { CI, CLOSED_UNMERGED, repairsChecks, STARTED } from "./states"
import { eventAt, move, timelineOf, type EndedEmpty } from "./store"
import { isHeld, pullIsHeld } from "./pause-held"
import { repliesFor } from "./answered"
import {
  buildTask,
  crowdedBy,
  earlierNotes,
  EXTRA_BRANCH_PREFIX,
  crowds,
  fitComments,
  scrub,
  teamComment,
  type TaskInput,
} from "./task"
import { newToolAccess } from "./tool-call"
import { toolWords, waitedForTools, waitForTools } from "./tool-wait"
import {
  confirmLimit,
  noteLimit,
  noteRefusal,
  PROOF_MS,
  sessionWorks,
  type MetLimit,
} from "./usage"
import {
  afterWait,
  firstPull,
  MAX_WAITS,
  readWait,
  waitIsOver,
  waitTarget,
  type Wait,
} from "./wait"

/**
 * One step of one fix run: look, decide, store. Waiting is stored state, so a
 * restart loses nothing. Rules decide what happens here; nothing a report or a
 * session says does.
 */

const MINUTE = 60_000
/** How long a session may work. A blocked one waits as long as it takes. */
export const SESSION_TIMEOUT_MS = 6 * 60 * MINUTE
/** A session that waited longer than this is not gone back to. */
export const RESUME_MAX_MS = 30 * 24 * 60 * MINUTE
/** How long a resumed session may say nothing before it counts as lost. */
export const UNHEARD_MS = 10 * MINUTE
/** No check at all this long after a commit was seen: there will be none. */
export const NO_CHECKS_MS = 10 * MINUTE
/** Checks appear one by one: with no list of them, wait before believing. */
export const CI_SETTLE_MS = 2 * MINUTE
/** How long no session provider may be able to take a run that has begun. */
const NO_PROVIDER_MS = 60 * MINUTE
/** How long the forge may keep refusing a step. */
const FORGE_TIMEOUT_MS = 60 * MINUTE
/** GitHub's compare lists no more files than this. */
const COMPARE_LIMIT = 300
export const NEEDS_HUMAN_LABEL = "needs-human"

type Forge = { forge: ForgeAdapter; repo: RepoName }

async function fail(
  db: Db,
  run: FixRun,
  now: Date,
  error: string,
  { ended, branch }: { ended?: EndedEmpty; branch?: string | null } = {},
) {
  const failed = await move(
    db,
    run,
    {
      state: "failed",
      error,
      outcome: "Failed",
      blockedOn: null,
      ...(branch ? { branch } : {}),
    },
    now,
    "Failed",
    error,
    ended && { ended },
  )
  if (failed) await settle(db, failed)
}

async function cancel(db: Db, run: FixRun, now: Date, reason: string) {
  const cancelled = await move(
    db,
    run,
    { state: "cancelled", outcome: reason, blockedOn: null },
    now,
    "Cancelled",
    reason,
  )
  if (cancelled) await settle(db, cancelled)
}

/** Notes what went wrong and leaves the run for the next pass. */
async function waitWith(db: Db, run: FixRun, now: Date, message: string) {
  await move(db, run, { error: message }, now)
}

/** Why the fixer cannot take a session now, or null. */
function notReady(status: Result<FixerStatus>): string | null {
  if (!status.ok) return status.message
  return status.signedIn ? null : FIXERS.signedOut
}

/**
 * A run that changes the workflows that check it is not merged like any other,
 * whatever the paths say: green could then mean that the check is gone. One
 * for a failing main branch, or a trusted one, says so to the person who does.
 */
function protectedFor(
  run: FixRun,
  paths: string[],
  mainBranch: boolean,
): string[] {
  return mainBranch ||
    run.strategy === "merge_dev" ||
    (run.trustedPerson && run.strategy !== "branch_only")
    ? [...new Set([...paths, PROTECTED_WORKFLOWS])]
    : paths
}

/** A trusted run whose trust is gone. */
async function lostTrust(db: Db, run: FixRun): Promise<Lost | null> {
  if (run.trustedPerson === null) return null
  const checked = await stillTrusted(db, run)
  return "lost" in checked ? checked.lost : null
}

/** The timeline event that says since when the test's branch cannot be read. */
const NO_ANSWER = "Waiting for the forge"

/** The forge did not answer a run that has yet to start: later, or never. */
async function forgeSilent(db: Db, run: FixRun, now: Date, message: string) {
  if (timelineOf(run).at(-1)?.event !== NO_ANSWER) {
    await move(db, run, { blockedOn: message }, now, NO_ANSWER, message)
  } else if (stuck(run, NO_ANSWER, now, FORGE_TIMEOUT_MS)) {
    await fail(db, run, now, message)
  }
}

/**
 * The failing test a run starts from: an earlier run's is taken over here, and
 * one the run has must still be where it was. Null: not now.
 */
async function startingPoint(
  db: Db,
  run: FixRun,
  now: Date,
  trusted: Requester[] | undefined,
): Promise<FixRun | null> {
  const kept =
    run.reproduceOnly || run.testBranch
      ? null
      : await keptTest(db, run, trusted?.map((row) => row.reportId) ?? null)
  const branch = run.testBranch ?? kept?.testBranch
  if (!branch) return run
  const linked = await forgeFor(db, run.repoId)
  const found = linked.ok
    ? await linked.forge.getBranch(linked.repo, branch)
    : linked
  if (!found.ok) {
    await forgeSilent(db, run, now, found.message)
    return null
  }
  const sha = found.branch?.sha
  if (!kept) {
    if (sha === run.testSha) return run
    await fail(db, run, now, "The branch with the failing test changed.")
    return null
  }
  // Changed since: not used.
  if (sha !== kept.testSha) return run
  return move(
    db,
    run,
    {
      step: "fix",
      testResult: kept.testResult,
      testBranch: kept.testBranch,
      testSha: kept.testSha,
      testFiles: kept.testFiles,
      testNote: kept.testNote,
      trustedReportIds: kept.trustedReportIds,
    },
    now,
    "Starting from a failing test",
    `Written by fix run #${kept.number}`,
  )
}

type WaitEnded = {
  /** For the session. */
  words: string
  change: Pick<FixRun, "buildsOnId" | "buildsOnSha">
}

/** How the run's wait ended, looked at again now. Null: the forge is silent. */
async function waitEnded(
  db: Db,
  run: FixRun,
  now: Date,
): Promise<WaitEnded | null> {
  const alone = {
    words: WAIT.alone,
    change: { buildsOnId: null, buildsOnSha: null },
  }
  if (solvedFor(run)) {
    const release = releasedFor(run)
    const { baseBranch: base } = run
    return {
      ...alone,
      words: release
        ? RELEASE.solved(release.package, release.version, base)
        : FINDING.solved(
            base,
            solvedIssue(run),
            run.waitPackage,
            stepLeft(run),
          ),
    }
  }
  const pull = pullWaitedFor(run)
  if (pull !== null) {
    const said = await pullWords(db, run, pull)
    if (said.ok) return { ...alone, words: said.words }
    await forgeSilent(db, run, now, said.message)
    return null
  }
  const tools = await toolWords(db, run)
  if (tools !== null) return { ...alone, words: tools }
  const { kind, target } = await afterWait(db, run)
  if (!target) return alone
  const { number } = await db.issue.findUniqueOrThrow({
    where: { id: target.issueId },
    select: { number: true },
  })
  if (kind === "merged") {
    const commit = await mergeCommitOf(db, target)
    return { ...alone, words: WAIT.afterMerge(number, run.baseBranch, commit) }
  }
  const linked = await forgeFor(db, run.repoId)
  const found = linked.ok
    ? await linked.forge.getBranch(linked.repo, target.branch!)
    : linked
  if (!found.ok) {
    await forgeSilent(db, run, now, found.message)
    return null
  }
  if (!found.branch) return alone
  const { sha } = found.branch
  return {
    words: buildWords(number, sha, target.branch!),
    change: { buildsOnId: target.id, buildsOnSha: sha },
  }
}

/** A person had it go on after it ended: what it pushed is its own. */
const triedAgain = (run: FixRun) =>
  timelineOf(run).some(({ event }) => event.startsWith(TRY_AGAIN.goesOn()))

/**
 * No provider that may have the run can take its next session, while others can
 * take other runs, so nothing else tells a person. After a while one is asked.
 */
async function noneTakes(db: Db, run: FixRun, now: Date, reason: string) {
  if (timelineOf(run).at(-1)?.event !== FIXERS.noneNow) {
    await move(db, run, { blockedOn: reason }, now, FIXERS.noneNow, reason)
  } else if (stuck(run, FIXERS.noneNow, now, NO_PROVIDER_MS)) {
    const ended = emptyOf(run)
    const why = ended.length > 0 ? whyNoneLeft(ended, reason) : run.error
    await fail(db, run, now, why ?? reason)
  } else {
    await move(db, run, { blockedOn: reason }, now)
  }
}

/** Whether triage's verdict alone starts it: its first run, before any work. */
const startsAlone = async (db: Db, run: FixRun): Promise<boolean> =>
  run.attempts === 0 &&
  !triedAgain(run) &&
  (await db.fixRun.count({
    where: { verdictId: run.verdictId, id: { not: run.id } },
  })) === 0

async function start(
  db: Db,
  run: FixRun,
  now: Date,
  given?: Choice,
): Promise<void> {
  const repo = await db.repo.findUniqueOrThrow({
    where: { id: run.repoId },
    include: { org: { select: { fixInstructions: true } } },
  })
  const without = await leftOutOf(db, run)
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: run.issueId },
    include: {
      app: { select: { name: true } },
      reports: {
        where: { pendingEmail: false, NOT: without },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          text: true,
          reporterId: true,
          channel: true,
          metadata: true,
          adminId: true,
        },
        take: 200,
      },
    },
  })
  // A run already under way is finished; one not started yet waits for it to be
  // switched on again (`runner.ts` leaves it in the queue).
  if (run.attempts === 0 && !repo.fixingEnabled) return
  if (issue.status === "closed") {
    return cancel(db, run, now, "The issue was closed")
  }
  // A retry reads the reports afresh, so only the person has to hold. What an
  // earlier session of the run left was written from its reports: those have to
  // hold too.
  const checked = run.trustedPerson
    ? await stillTrusted(
        db,
        run.testResult || run.abandonNote || run.waitNote || leftByCut(run)
          ? run
          : { ...run, trustedReportIds: [] },
      )
    : null
  if (checked && "lost" in checked) {
    await cancel(db, run, now, trustNotes[checked.lost])
    return handToPerson(db, run, now, lostWords(checked.lost))
  }
  const verdict = run.verdictId
    ? await db.verdict.findUnique({ where: { id: run.verdictId } })
    : null
  // It may have waited long: others can have added a report by now. What is
  // looked at here has every report that was read above.
  const finding =
    run.trustedPerson === null && verdict?.source === "ai"
      ? await findingNeedsPerson(db, run.issueId, run.repoId)
      : null
  const handed =
    run.attempts === 0 && verdict?.source === "ai"
      ? await handedOver(db, run.issueId, run.repoId, run.id)
      : null
  // Not one a person had tried again: they said fix.
  const untrusted =
    run.trustedPerson === null &&
    verdict?.source === "ai" &&
    (await startsAlone(db, run))
      ? await untrustedNeedsPerson(db, run.issueId)
      : null
  const held = finding ?? handed?.needsPerson ?? untrusted
  if (held) {
    await cancel(db, run, now, held)
    return handToPerson(db, run, now, {
      note: held,
      activity: FINDING.toPerson,
    })
  }
  const trusted = checked?.reports
  const ready = await startingPoint(db, run, now, trusted)
  if (!ready) return
  run = ready
  const choice = given ?? (await chooseFixer(db, { fix: run }, now))
  if (!choice.seat) {
    if ("reason" in choice) {
      const ended = emptyOf(run)
      if (choice.spent) {
        const why = ended.length > 0 ? whyEmpty(ended, choice.reason) : null
        return fail(db, run, now, run.error ?? why ?? choice.reason)
      }
      // One that has not begun holds no place, and says so in the queue.
      const begun = run.state === "starting" || run.attempts > 0
      if (begun && !choice.every) {
        return noneTakes(db, run, now, choice.reason)
      }
      await move(db, run, { blockedOn: choice.reason }, now)
    }
    return
  }
  const { seat } = choice
  const fixer = await fixerById(db, seat.id)
  const about = await fixer.status()
  const reason = notReady(about)
  if (reason) {
    await move(db, run, { blockedOn: reason }, now)
    return
  }
  if (outOfTries(run)) {
    return fail(db, run, now, run.error ?? "The session could not be started.")
  }
  const base = await readyBase(db, run)
  if (!base.ok) return forgeSilent(db, run, now, base.message)
  if (base.made) {
    const { made, madeDetail } = EMPTY_REPO
    const moved = await move(db, run, {}, now, made, madeDetail(run.baseBranch))
    if (!moved) return
    run = moved
  }
  const extra = await readsForFix(db, run, repo)
  if (!extra.ok) return forgeSilent(db, run, now, extra.message)
  // Before it is told what became of what it asked for.
  await noteStart(
    db,
    run.id,
    extra.reads.map((read) => read.repo),
    now,
  )

  const ended = run.waitNote ? await waitEnded(db, run, now) : null
  if (run.waitNote && !ended) return

  // Built on trust until its requester answered: still only their words.
  const heard =
    !trusted && verdict?.trustedName ? await heardOn(db, issue) : null
  // Trusted: only what trusted people wrote. Not the other reports, nor what
  // the reviewer wrote after reading them.
  // The texts are the ones the check just read.
  const used = trusted
    ? trusted.map((row) => ({ id: row.reportId, text: row.text }))
    : issue.reports.filter((row) => !heard || heard.includes(row.reporterId))
  const reasoning = (!trusted && verdict?.reasoning) || null
  // One that only reproduces has nothing to ask.
  const askCall =
    run.step === "fix"
      ? await newAskCall(
          db,
          { fixRunId: run.id },
          { fixerId: seat.id, environment: environmentAt(repo, seat.id) },
          now,
        )
      : null
  const linked = askCall && (await forgeFor(db, run.repoId))
  const endTools = linked?.ok
    ? await hasSessionTools(linked, {
        branch: run.testBranch || run.baseBranch,
        reads: extra.reads.filter(isAttached).length,
      })
    : false
  const comments = await taskComments(db, issue.id, { tools: endTools })
  const { pairs } = extra
  const byMessage = run.step === "fix" && !askCall
  const mayUseTools = run.step === "fix" && (await newToolAccess(db, run))
  const toolsNamed =
    mayUseTools && verdict ? await namedTools(db, run, verdict.tools, now) : []
  const inTaskIds = used.map(({ id }) => id)
  const written = inTaskIds.flatMap(
    (id) => issue.reports.find((report) => report.id === id) ?? [],
  )
  const evidence = await evidenceFor(db, run, {
    repo,
    reports: written,
    teamWords: [
      ...written
        .filter(({ channel, adminId }) => channel === "admin" && adminId)
        .map(({ text }) => text),
      ...comments.shown.map(({ body }) => body),
    ],
    trusted: Boolean(trusted ?? heard),
  })
  const left = await leftBefore(
    db,
    run,
    trusted?.map((row) => row.reportId) ?? null,
  )
  const maxLength = (about.ok && about.taskChars) || Infinity
  const taskInput = {
    maxLength,
    askCall,
    endTools,
    byMessage,
    mayUseTools,
    toolsNamed,
    repo: repo.fullName,
    appName: issue.app.name,
    issueNumber: issue.number,
    title: trusted ? null : issue.title,
    summary: trusted ? null : issue.publicSummary,
    // Triage may have read the name of a private repository.
    reasoning:
      reasoning && (await namesPrivate(db, run, reasoning)) ? null : reasoning,
    reports: used.map((report) => report.text),
    evidence,
    logs: await logsFor(db, inTaskIds),
    baseBranch: run.baseBranch,
    protectedPaths: protectedFor(run, repo.protectedPaths, issue.mainBranch),
    trusted: Boolean(trusted),
    mainBranch: issue.mainBranch,
    failedSetup: issue.mainBranch && (await failedSetup(db, run)),
    confidential: issue.confidential,
    privateWords:
      (await hiddenFrom(db, inTaskIds, repo)) ||
      (await hiddenFromAny(db, inTaskIds, pairs.mayBePublic)) ||
      (evidence.internal && repo.private !== true) ||
      (repo.private !== true &&
        (await fromPrivateRepo(db, issue.id, repo.id))) ||
      (await privateHere(db, issue.id, repo)),
    wanted: verdict?.source === "human",
    neededBy: await goingOnWithout(db, issue.id),
    comments: comments.shown.map(({ body }) => body),
    olderComments: comments.older.length,
    replyRule: comments.rule,
    said: await saidBefore(
      db,
      { orgId: run.orgId, issueId: issue.id },
      { persons: false, trusted: Boolean(trusted ?? heard) },
    ),
    step: run.step,
    ...(run.step === "fix" && run.testBranch
      ? { test: { branch: run.testBranch } }
      : {}),
    testNote: run.testNote,
    generalInstructions: repo.org.fixInstructions,
    instructions: repo.fixerInstructions,
    reads: extra.reads,
    fixedPrivate: extra.fixedPrivate,
    targetBranch: run.targetBranch ?? repo.targetBranch,
    // This run's own question first: its session could not be gone back to.
    question:
      run.abandonNote ??
      (await askedBefore(db, run, trusted?.map((row) => row.reportId) ?? null)),
    // Nor one that holds another fix's code: this session starts without it.
    pushed: run.buildsOnSha
      ? null
      : (leftByCut(run) ??
        ((run.abandonNote || triedAgain(run)) && run.branch !== run.testBranch
          ? run.branch
          : null)),
    left: left && (await namesPrivate(db, run, left.words)) ? null : left,
    waited: ended && {
      note: run.waitNote!,
      words: [
        ended.words,
        ...((solvedFor(run) || waitedForTools(run)) &&
        run.branch &&
        run.branch !== run.testBranch
          ? [FINDING.pushedTo(run.branch)]
          : []),
      ].join("\n"),
    },
    // With one at a time there is nothing beside it.
    others:
      repo.parallelFixes > 1 && run.step === "fix"
        ? await otherWork(db, run)
        : null,
  }
  // Without room for what goes for the other repository, it is asked for there.
  const { input, paired, reads } = fitPairs(taskInput, pairs.paired)
  // Said out loud, not sent short. Only a provider with a limit gets here.
  if (!input) {
    const words = INSTRUCTIONS.noRoom(maxLength, crowdedBy(taskInput))
    return fail(db, run, now, words)
  }
  const task = buildTask(input)
  const inTask = input.comments.length
  const [first, rest] = [
    comments.shown.slice(0, inTask),
    comments.shown.slice(inTask),
  ]
  const commentIds = [...comments.older, ...first.map(({ id }) => id)]
  const restIds = rest.map(({ id }) => id)
  // Stored before the call: a crash during it still counts as a try.
  const starting = await move(
    db,
    run,
    {
      state: "starting",
      attempts: run.attempts + 1,
      taskText: withoutCode(task, askCall),
      trustedReportIds: trusted ? used.map((report) => report.id) : [],
      toldConfidentialAt: issue.confidential ? now : null,
      toldChangeAt: now,
      reads,
      sessionId: null,
      sessionUrl: null,
      fixerId: seat.id,
      fixerName: seat.name,
      fixerModel: null,
      fixerWhy: seat.why,
      branch: null,
      heardAt: null,
      limitedAt: null,
      blockedOn: null,
      error: null,
      ...ended?.change,
    },
    now,
    ...(extra.left.length > 0
      ? [READS.leftOut, READS.leftOutWhy(extra.left)]
      : []),
  )
  if (!starting || (await heldMeanwhile(db, starting, run, now))) return
  // A trusted run never gets anybody else's.
  if (!trusted) {
    await noteLeftOut(db, run, await db.report.count({ where: without }), now)
  }
  const names = reads.map((read) => read.repo)
  const attached = reads.filter(isAttached).map((read) => read.repo)
  await claimForTask(db, run.id, commentIds)
  await forgetDelivery(db, run.id, restIds)

  const started = await fixer.start({
    repo: repo.fullName,
    baseBranch: (run.step === "fix" && run.testBranch) || run.baseBranch,
    ...(attached.length > 0 ? { readRepos: attached } : {}),
    task,
    title: `${run.step === "reproduce" ? "Reproduce" : "Fix"} Kaido issue ${issue.number} (run ${run.number})`,
    environmentId: environmentAt(repo, seat.id),
  })
  const session =
    started.ok && (restIds.length > 0 || input.notesLater)
      ? await withRest(db, starting, started, input, now)
      : started
  if (!session.ok) {
    const limit = limitInError(session.message, now)
    if (limit) {
      await noteRefusal(db, seat.id, limit, now)
      return notTaken(db, starting, run, now)
    }
    if (session.code === "CONFLICT") {
      return fail(db, starting, now, session.message)
    }
    const { passed, waits, data } = didNotStart(starting, run, seat)
    if (!passed && !waits && starting.attempts >= MAX_ATTEMPTS) {
      return fail(db, starting, now, session.message)
    }
    await move(
      db,
      starting,
      {
        ...data,
        // The next one goes on from what is there.
        branch: run.branch,
        error: session.message,
        // In the queue it holds no place meanwhile.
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
  const readsLeft = (started.ok && started.readsLeft) || []
  const cloned = names.filter((name) => !readsLeft.includes(name))
  // One it has to clone itself it may only read.
  const changes = paired.filter(({ repo }) =>
    cloned.some((name) => sameRepo(name, repo)),
  )
  const running = await move(
    db,
    starting,
    {
      state: "session_running",
      sessionId: session.externalId,
      sessionUrl: session.url,
      fixerModel: modelOf(session.model),
      failedFixers: [],
      startedAt: now,
      waitingSince: null,
    },
    now,
    STARTED,
    [
      FIXERS.ranOn(seat.name, modelOf(session.model)),
      seat.why.replace(/\.$/, ""),
      ...(cloned.length > 0 ? [READS.sessionReads(cloned)] : []),
      ...(changes.length > 0
        ? [READS.sessionChanges(changes.map(({ repo }) => repo))]
        : []),
      ...(readsLeft.length > 0 ? [READS.overLimit(readsLeft)] : []),
      ...(byMessage ? [BY_MESSAGE.works] : []),
    ].join(". "),
  )
  // Stopped while it was starting.
  if (!running) {
    await endSession(db, { ...starting, sessionId: session.externalId }, now)
    return
  }
  await noteReads(db, starting, reads, changes, now)
  if (!run.reproduceOnly) {
    // From now on the issue is the fixer's, and triage leaves it alone.
    await db.issue.updateMany({
      where: { id: run.issueId, fixerSince: null },
      data: { fixerSince: now },
    })
  }
  await markSent(db, run.id, commentIds, now)
}

/**
 * The task with the repositories the session may change too. What is said of
 * those that no one expects a change in gives way to the rest of the task.
 */
function fitPairs<T extends TaskInput & { reads: ReadRepo[] }>(
  task: T,
  all: Paired[],
) {
  const fit = (paired: Paired[]) => {
    const reads = changeableIn(task.reads, paired)
    return { paired, reads, input: fitComments({ ...task, reads, paired }) }
  }
  const expected = all.filter(({ repo }) =>
    task.reads.some((read) => read.changes && sameRepo(read.repo, repo)),
  )
  const some = fit(expected)
  const least = some.input ? some : fit([])
  if (expected.length === all.length) return least
  const whole = fit(all)
  return crowds(whole.input, least.input) || !whole.input ? least : whole
}

/** The tools that triage says the fix needs, asked for before it starts. */
async function namedTools(
  db: Db,
  run: FixRun,
  tools: unknown,
  now: Date,
): Promise<AccessAnswer[]> {
  const needs = readNeededTools(tools)
  if (needs.length === 0) return []
  const asked = await askForTools(db, run, needs, now)
  // The session can still ask by itself.
  return asked.ok
    ? asked.answers.filter(({ state }) => state !== "unknown")
    : []
}

/** What the new session has to read, on the issue once for each run. */
async function noteReads(
  db: Db,
  run: FixRun,
  reads: ReadRepo[],
  paired: Paired[],
  now: Date,
) {
  if (reads.length === 0) return
  if (timelineOf(run).some(({ event }) => event === STARTED)) return
  const { starts, read } = ACCESS.activity
  const lines = reads.map(({ repo, changes, why }) =>
    read(
      repo,
      changes === true,
      oneLine(why ?? "", 300),
      paired.some((pair) => sameRepo(pair.repo, repo)),
    ),
  )
  await noteAccess(db, run, starts(run.number, lines), now)
}

/**
 * Sends a session that just started the comments its task had no room for.
 * One that may not have them never works on: it is put away, as if it had not
 * started. Where its provider takes no message yet, they go in when its turn
 * ends (`sendMissed`), as its task says to wait for them.
 */
async function withRest<T extends { externalId: string }>(
  db: Db,
  run: FixRun,
  session: T,
  input: TaskInput,
  now: Date,
): Promise<Result<T>> {
  const inTask = input.comments?.length ?? 0
  const { externalId } = session
  const sent = await sendWaiting(
    db,
    { ...run, sessionId: externalId },
    (comments) =>
      [
        ...(input.notesLater ? [COMMENTS.earlier, earlierNotes(input)] : []),
        ...(comments.length > 0
          ? [
              COMMENTS.rest,
              ...comments.map((body, index) =>
                teamComment(body, inTask + index + 1),
              ),
            ]
          : []),
      ].join("\n\n"),
  )
  if (sent.ok || (sent.code === "CONFLICT" && !input.notesLater)) {
    return { ...session, ok: true }
  }
  await endSession(db, { ...run, sessionId: externalId }, now)
  // For a start, CONFLICT would say that a session works on unseen.
  return sent.code === "CONFLICT" ? refused("INVALID", sent.message) : sent
}

/**
 * The account had no usage left for it, or its session is still at a turn
 * (`busy`): the run is where it was, and has not used up a try. Said once,
 * however often it is tried.
 */
async function notTaken(
  db: Db,
  run: FixRun,
  before: FixRun,
  now: Date,
  busy = false,
) {
  const event = busy ? LEFT.busy : LIMIT.refused
  const said = timelineOf(run).at(-1)?.event === event
  await move(
    db,
    run,
    {
      state: before.state,
      attempts: before.attempts,
      branch: before.branch,
      limitedAt: before.limitedAt,
      heardAt: before.heardAt,
      buildsOnId: before.buildsOnId,
      buildsOnSha: before.buildsOnSha,
      blockedOn: busy ? LEFT.busy : null,
      error: null,
    },
    now,
    said ? undefined : event,
    busy ? undefined : LIMIT.refusedDetail,
  )
}

/** The turn that its session was still at has taken longer than any may. */
export const turnOverdue = (run: FixRun, now: Date): boolean =>
  timelineOf(run).at(-1)?.event === LEFT.busy &&
  stuck(run, LEFT.busy, now, SESSION_TIMEOUT_MS)

/**
 * A person pressed Hold while this run was on its way out of the queue. The
 * hold is stored before it looks for runs to stop, so one of the two always
 * sees the other. The run is back where it was, and has not used up a try.
 */
async function heldMeanwhile(
  db: Db,
  run: FixRun,
  before: FixRun,
  now: Date,
): Promise<boolean> {
  if (!(await isHeld(db, run.issueId))) return false
  await move(
    db,
    run,
    {
      state: "queued",
      attempts: before.attempts,
      branch: before.branch,
      limitedAt: before.limitedAt,
      heardAt: before.heardAt,
      buildsOnId: before.buildsOnId,
      buildsOnSha: before.buildsOnSha,
      blockedOn: null,
      error: null,
    },
    now,
    HOLD_WORDS.run,
  )
  return true
}

/**
 * The session stopped on the usage limit. The run waits in the queue, where no
 * time limit counts and nobody is asked, and the same session goes on.
 */
async function hold(db: Db, run: FixRun, now: Date, limit: MetLimit) {
  await noteLimit(db, fixerIdOf(run), limit, run.startedAt, now)
  await move(
    db,
    run,
    { state: "queued", limitedAt: now, blockedOn: null, error: null },
    now,
    LIMIT.stopped,
    LIMIT.stoppedDetail,
  )
}

/** The branch Kaido itself merges the run into once checks pass, or null. */
const mergesInto = (run: FixRun) =>
  run.strategy === "merge_dev" ? run.targetBranch : null

/**
 * Where a run with an open pull request goes once its session is done and
 * pushed nothing. Kaido looks at it again where it merges, and where a person
 * has to be told once more what they approve.
 */
const afterTurn = (run: FixRun) =>
  mergesInto(run) || staysForPerson(run) ? "branch_pushed" : "pr_open"

/**
 * Whether all that came onto the run's branch since `headSha` is Kaido's own.
 * Its branch is open to the team, and Kaido merges only what it knows. `turned`:
 * the run's session just ended its turn. What is not Kaido's never becomes
 * `headSha`, so it is seen again wherever the run goes on.
 */
async function known(
  db: Db,
  run: FixRun,
  linked: Forge,
  sha: string,
  turned = false,
): Promise<
  | { ok: true; ours: boolean; unsigned?: boolean }
  | { ok: false; message: string }
> {
  if (sha === run.headSha) return { ok: true, ours: true }
  const found = await onlyOurs(db, linked, {
    repoId: run.repoId,
    bases: [run.targetBranch, run.baseBranch].filter((name) => name !== null),
    // What it was built on is another fix's, judged with that one.
    from: run.headSha ?? run.buildsOnSha,
    to: sha,
    sessionId: run.sessionId,
    turn: !turned ? undefined : run.headSha === null ? "first" : "later",
  })
  if (found.ok) return found
  return found.code === "UNAVAILABLE" || found.code === "RATE_LIMITED"
    ? { ok: false, message: found.message }
    : { ok: true, ours: false }
}

/** A person merges it: what is on the branch is not all Kaido's. */
const leaveMerge = (db: Db, run: FixRun, now: Date) =>
  move(
    db,
    run,
    { strategy: "pr", deliveryByRules: false },
    now,
    CHECKS.byOthers,
  )

/**
 * A turn that ended without its work being judged: what it pushed is kept as
 * known, as nobody can tell later whose it was.
 */
async function keepPushed(db: Db, run: FixRun, now: Date) {
  if (!run.prNumber || !mergesInto(run)) return run
  const linked = await forgeFor(db, run.repoId)
  const head = linked.ok
    ? await linked.forge.getBranch(linked.repo, run.branch!)
    : null
  const sha = head?.ok ? head.branch?.sha : null
  if (!linked.ok || !sha || sha === run.headSha) return run
  const pushed = await known(db, run, linked, sha, true)
  return pushed.ok && pushed.ours ? move(db, run, { headSha: sha }, now) : run
}

type Outside = {
  words: string[]
  rules: string[]
  /** The words say what to do: nothing else has to. */
  enough: boolean
}

/** What a session is told of the checks it waited for, and may do about them. */
async function outsideWords(db: Db, run: FixRun): Promise<Outside> {
  const repo = await rerunsIn(db, run)
  if (!repo) return { words: [], rules: [], enough: false }
  const rules = [`${OUTSIDE.rules}\n${outsideRules(repo)}`]
  const why = wokenFor(run)
  if (!why) return { words: [], rules, enough: false }
  const words = [OUTSIDE.words[why]]
  // Read again: it is what fails now that counts.
  const back = why === "still" || why === "other"
  const seen = back ? await seenOutside(db, run) : null
  if (seen?.state === "failed") words.push(currentFailure(seen))
  return { words, rules, enough: back }
}

// Keep the repair head separate from headSha, which is trusted for merging.
const signingHead = (run: FixRun) =>
  timelineOf(run).findLast(
    (e) => e.event === CHECKS.unsigned || e.event === RESUME.resumed,
  )?.unsignedSha

/** What a session is told when it goes on. */
function resumeMessage(
  run: FixRun,
  comments: string[],
  waited: WaitEnded | null,
  outside: Outside,
  confidential: boolean,
  replies: string | null = null,
  blocked: string | null = null,
): string {
  const signing = signingHead(run)
  const back = untold(run)
  const before = back && earlierFailures(back.before)
  return [
    ...(signing ? [CHECKS.sign] : []),
    ...(run.limitedAt ? [LIMIT.words] : []),
    ...(back
      ? back.now.clash
        ? [CHECKS.clashWords(run.targetBranch!)]
        : [
            CHECKS.words,
            mergesInto(run) ? CHECKS.thenKaido : CHECKS.thenPerson,
            ...(back.now.checks.some(({ seen }) => seen)
              ? [CHECKS.inBatch]
              : []),
            currentFailure(back.now),
          ]
      : []),
    ...(before
      ? [isRepeat(back) ? CHECKS.earlier : CHECKS.earlierOther, before]
      : []),
    ...(waited ? [waited.words] : []),
    ...outside.words,
    ...(comments.length > 0
      ? [RESUME.words, RETRY]
      : signing || run.limitedAt || waited || back || outside.enough || replies
        ? []
        : [RESUME.noWords]),
    ...comments,
    ...(replies ? [replies] : []),
    ...(blocked ? [blocked] : []),
    ...(confidential ? [CONFIDENTIAL_WORDS] : []),
    RESUME.goOn,
    ...outside.rules,
    ...(run.prNumber ? [RESUME.samePull] : []),
  ].join("\n\n")
}

/** The timeline event that says since when the session cannot be reached. */
export const NO_SESSION = "Waiting for the session"

/** The run's turn has come: its own session goes on, with what is new. */
async function resume(db: Db, run: FixRun, now: Date): Promise<void> {
  const issue = await db.issue.findUniqueOrThrow({ where: { id: run.issueId } })
  if (issue.status === "closed" && !run.prNumber) {
    return cancel(db, run, now, "The issue was closed")
  }
  const fixer = await fixerOf(db, run)
  const reason = notReady(await fixer.status())
  if (reason) {
    await move(db, run, { blockedOn: reason }, now)
    return
  }
  if (run.startedAt && now.getTime() - +run.startedAt > RESUME_MAX_MS) {
    return notResumed(db, run, now, RESUME.tooOld)
  }
  if (run.prNumber) {
    // Settled while it waited its turn: nobody is woken for it.
    const linked = await forgeFor(db, run.repoId)
    const pr = linked.ok ? await ownPull(run, linked) : linked
    if (pr.ok && pr.pr.merged) {
      return merged(db, run, now, pr.pr, "Pull request merged")
    }
    if (pr.ok && pr.pr.state === "closed") {
      return cancel(db, run, now, CLOSED_UNMERGED)
    }
    if (issue.status === "closed") {
      const result = linked.ok
        ? await forHuman(db, run, now, linked, CHECKS.issueClosed)
        : linked
      return result.ok ? undefined : waitWith(db, run, now, result.message)
    }
  }
  const poll = await fixer.poll(run.sessionId!)
  // An archived one may be allowed back.
  const there =
    poll.ok && poll.state === "gone"
      ? await fixer.unarchive(run.sessionId!)
      : poll
  if (!there.ok && there.code === "UNAVAILABLE") {
    const { message } = there
    if (timelineOf(run).at(-1)?.event !== NO_SESSION) {
      await move(db, run, { blockedOn: message }, now, NO_SESSION, message)
    } else if (stuck(run, NO_SESSION, now, UNHEARD_MS)) {
      await notResumed(db, run, now, message)
    }
    return
  }
  if (!poll.ok) return notResumed(db, run, now, poll.message)
  // It went on by itself when the limit reset: nothing to tell it.
  if (run.limitedAt && wentOnAlone(poll, run.limitedAt)) {
    const works = await move(
      db,
      run,
      {
        state: "session_running",
        startedAt: now,
        heardAt: null,
        limitedAt: null,
        blockedOn: null,
      },
      now,
      LIMIT.resumed,
    )
    if (works && (await heldMeanwhile(db, works, run, now))) {
      await fixer.stop(run.sessionId!)
    }
    return
  }
  if (!there.ok) {
    return notResumed(db, run, now, `${RESUME.gone} ${there.message}`)
  }
  const waited = run.waitingSince ? await waitEnded(db, run, now) : null
  if (run.waitingSince && !waited) return
  const signing = signingHead(run)
  if ((run.prNumber || signing) && mergesInto(run)) {
    // Somebody may have taken it over while no session worked on it.
    const linked = await forgeFor(db, run.repoId)
    const head = linked.ok
      ? await linked.forge.getBranch(linked.repo, run.branch!)
      : linked
    if (!head.ok) return waitWith(db, run, now, head.message)
    if (head.branch?.sha !== (signing ?? run.headSha)) {
      if (signing) {
        await move(db, run, { state: "branch_pushed" }, now, CHECKS.byOthers)
        return
      }
      const left = await leaveMerge(db, run, now)
      if (!left) return
      run = left
    }
  }
  // Stored before the call: after a crash during it, `advance` finds a session
  // that may be at work, and gives it up before anything else starts.
  const starting = await move(
    db,
    run,
    {
      state: "starting",
      blockedOn: null,
      error: null,
      // Its work still holds the first one's, whatever it waited for since.
      ...(run.buildsOnSha ? {} : waited?.change),
    },
    now,
  )
  if (!starting || (await heldMeanwhile(db, starting, run, now))) return
  // What it asked before the usage limit still stands.
  await mayAskAgain(db, { fixRunId: run.id }, run.limitedAt !== null)
  const keyCall = await nextKeyCall(db, { fixRunId: run.id }, now)
  const outside = await outsideWords(db, starting)
  const untoldYet = issue.confidential && !run.toldConfidentialAt
  const replies = await repliesFor(db, starting)
  const blocked = await blockedWords(db, starting)
  const unanswered = lastAsked(starting)?.sent === false
  const sent = await sendWaiting(db, starting, (comments) =>
    [
      resumeMessage(
        starting,
        comments,
        waited,
        outside,
        untoldYet,
        replies,
        blocked,
      ),
      ...(unanswered ? [BY_MESSAGE.lost] : []),
      ...(keyCall ? [keyAgain(keyCall)] : []),
    ].join("\n\n"),
  )
  const limit = sent.ok ? null : limitInError(sent.message, now)
  if (limit) {
    await noteRefusal(db, fixerIdOf(run), limit, now)
    return notTaken(db, starting, run, now)
  }
  if (!sent.ok && sent.code === "CONFLICT" && !turnOverdue(run, now)) {
    return notTaken(db, starting, run, now, true)
  }
  // It may have arrived all the same, so that session is put away.
  if (!sent.ok) return notResumed(db, starting, now, sent.message)
  const running = await move(
    db,
    starting,
    {
      state: "session_running",
      startedAt: now,
      limitedAt: null,
      waitingSince: null,
      heardAt: timeOf(poll.lastMessage?.at) ?? now,
      ...(untoldYet ? { toldConfidentialAt: now } : {}),
    },
    now,
    RESUME.resumed,
  )
  // Stopped while the message went in, which woke it.
  if (!running) await endSession(db, run, now)
}

/**
 * Stops and archives a session that may have got the message, so that it is
 * not at work beside the next one. False while the fixer does not answer: the
 * run keeps its repository until then.
 */
async function putAway(db: Db, run: FixRun, now: Date): Promise<boolean> {
  const fixer = await fixerOf(db, run)
  const reason = notReady(await fixer.status())
  if (reason) {
    await move(db, run, { blockedOn: reason }, now)
    return false
  }
  const works = await stopSession(db, run)
  const archived = await fixer.archive(run.sessionId!)
  // Refused: it is gone, or archived already.
  if (archived.ok || archived.code !== "UNAVAILABLE") {
    // The next one waits for its end.
    if (works && !run.prNumber) await endSession(db, run, now)
    return true
  }
  const { message } = archived
  if (timelineOf(run).at(-1)?.event !== NO_SESSION) {
    await move(db, run, { blockedOn: message }, now, NO_SESSION, message)
    return false
  }
  if (!stuck(run, NO_SESSION, now, UNHEARD_MS)) return false
  // The run goes on without it, and it is tried again apart from that.
  if (!run.prNumber) await endSession(db, run, now)
  return true
}

/**
 * The session cannot go on. A new one starts, with the question and the answer
 * in its task; a pull request that is open stays as it is.
 */
async function notResumed(db: Db, run: FixRun, now: Date, why: string) {
  // Still queued: it was sent nothing.
  if (run.state !== "queued" && !(await putAway(db, run, now))) return
  if (run.prNumber) {
    const waiting = await unsentComments(db, run)
    await markFailed(
      db,
      run.id,
      waiting.map((comment) => comment.id),
    )
    // From the queue nothing was asked of it, so nothing there is its own.
    const kept = run.state === "queued" ? run : await keepPushed(db, run, now)
    if (!kept) return
    await move(
      db,
      kept,
      // What a session that did get the message pushed is checked first.
      {
        state: run.state === "queued" ? afterTurn(run) : "branch_pushed",
        limitedAt: null,
        blockedOn: null,
      },
      now,
      RESUME.failed,
      why,
    )
    return
  }
  const again = await move(
    db,
    run,
    {
      state: "starting",
      attempts: 0,
      sessionId: null,
      sessionUrl: null,
      limitedAt: null,
      blockedOn: null,
    },
    now,
    RESUME.failed,
    `${why} ${run.waitingSince ? WAIT.startsNew : RESUME.startsNew}`,
  )
  if (again && run.state === "queued") await endSession(db, run, now)
}

const timeOf = (at: string | undefined): Date | null => {
  const time = at ? new Date(at) : null
  return time && !Number.isNaN(time.getTime()) ? time : null
}

/** Whether a resumed session has said something since. */
function heard(run: FixRun, { lastMessage }: FixerPoll): boolean {
  if (!run.heardAt) return true
  if (!lastMessage) return false
  const at = timeOf(lastMessage.at)
  if (at) return at > run.heardAt
  // Without a time: anything but the limit, or the question or wait it had.
  if (saysLimit(lastMessage.text)) return false
  const before = lastAsked(run)
  if (before?.sent && readMessageCall(lastMessage.text)?.id === before.call)
    return false
  const waited = readWait(lastMessage.text)?.note
  if (waited !== undefined && waited === run.waitNote) return false
  const outside = readOutside(lastMessage.text)
  if (outside !== null && outside === run.outsideNote) return false
  const asked = readAbandon(lastMessage.text)?.note
  if (asked === undefined) return true
  // A question it asked by a call was put to its words: they came without it.
  return ![
    run.abandonNote,
    splitForm(run.abandonNote ?? "")?.rest ?? null,
  ].includes(asked)
}

/**
 * The session works on an open pull request and its turn brought nothing to
 * judge. The pull request stays, once what is on it was checked.
 */
async function recheck(db: Db, run: FixRun, now: Date, reason: string) {
  const kept = await keepPushed(db, run, now)
  if (!kept) return
  await move(
    db,
    kept,
    { state: "branch_pushed", blockedOn: null, error: null },
    now,
    reason,
  )
}

/**
 * Its session did not end by itself: it is stopped, what it pushed is kept, and
 * a new one goes on from there. `polled`: the branch it names.
 */
async function cutShort(
  db: Db,
  run: FixRun,
  now: Date,
  reason: string,
  polled: string | undefined,
  said?: string,
) {
  // Nobody waits for what it asked for any more.
  await cancelAccess(db, run.id, now)
  if (run.prNumber) {
    await (await fixerOf(db, run)).stop(run.sessionId!)
    return recheck(db, run, now, reason)
  }
  const branch =
    run.step === "fix" && !run.buildsOnSha
      ? ((await leftBehind(db, run, polled)) ?? leftByCut(run))
      : null
  return retryOrFail(db, run, now, reason, said, { branch })
}

/**
 * Its session had its time, so another provider gets the run. Only where none
 * can take it does a person. `polled`: the branch it names.
 */
async function giveUp(
  db: Db,
  run: FixRun,
  now: Date,
  reason: string,
  polled?: string,
) {
  if (run.prNumber) return recheck(db, run, now, reason)
  const at = { id: fixerIdOf(run), spent: spentIn(emptyOf(run)) }
  if (await takenElsewhere(db, { fix: run }, at, now)) {
    return cutShort(db, run, now, reason, polled)
  }
  await fail(db, run, now, reason, {
    ended: endedEmpty(run, undefined),
    // The next try can be a new session: it goes on from what is there.
    branch:
      run.step === "fix" && !run.buildsOnSha
        ? ((await leftBehind(db, run, polled)) ?? leftByCut(run))
        : null,
  })
  await endSession(db, run, now)
}

/**
 * Its session ended with nothing, `said` being its last words. A new one
 * starts: at another provider once this one had its tries, or at once where it
 * was `cut` short, and only where no other can take it does a person get the
 * run.
 */
async function retryOrFail(
  db: Db,
  run: FixRun,
  now: Date,
  reason: string,
  said?: string,
  cut?: EndedEmpty["cut"],
) {
  if (run.prNumber) return recheck(db, run, now, reason)
  const ended = { ...endedEmpty(run, said), ...(cut ? { cut } : {}) }
  const all = [...emptyOf(run), ended]
  const spent = spentIn(all)
  const leaves = spent.includes(ended.provider)
  const why = leaves ? whyEmpty(all, reason) : reason
  const branch = cut ? cut.branch : leftByCut(run)
  const goes =
    (leaves || cut !== undefined) &&
    (await takenElsewhere(db, { fix: run }, { id: ended.provider, spent }, now))
  if (leaves && !goes) {
    await fail(db, run, now, why, { ended, branch })
    if (cut) await endSession(db, run, now)
    return
  }
  const again = await move(
    db,
    run,
    {
      state: "starting",
      // `spent` counts these. What is left is for one that does not start.
      attempts: Math.min(run.attempts, MAX_ATTEMPTS - 1),
      sessionId: null,
      sessionUrl: null,
      ...(branch ? { branch } : {}),
      error: why,
      blockedOn: null,
    },
    now,
    goes ? FIXERS.goesElsewhere : "Trying once more",
    why,
    { ended },
  )
  if (!again) return
  // One that was cut short may still be at work.
  if (cut) await endSession(db, run, now)
  else await archiveSession(db, run)
}

/** A branch name a session may have pushed: never one Kaido merges into. */
function usableBranch(branch: string | undefined, run: FixRun) {
  return branch &&
    /^[\w][\w./-]{0,199}$/.test(branch) &&
    !branch.includes("..") &&
    !branch.toLowerCase().startsWith(EXTRA_BRANCH_PREFIX) &&
    branch !== run.baseBranch &&
    branch !== run.targetBranch &&
    branch !== run.testBranch
    ? branch
    : null
}

/**
 * Whether the branch belongs to another run: its failing test, which is never
 * delivered, or, for a test, its fix.
 */
async function othersBranch(db: Db, run: FixRun, branch: string) {
  const count = await db.fixRun.count({
    where: {
      repoId: run.repoId,
      id: { not: run.id },
      OR: [
        { testBranch: branch },
        ...(run.step === "reproduce" ? [{ branch }] : []),
      ],
    },
  })
  return count > 0
}

/**
 * The branch with commits that a run leaves behind without a pull request, or
 * null. Where the forge cannot say, it is named: better once too often.
 */
async function leftBehind(db: Db, run: FixRun, polled: string | undefined) {
  const branch = run.branch ?? usableBranch(polled, run)
  if (!branch || (await othersBranch(db, run, branch))) return null
  const linked = await forgeFor(db, run.repoId)
  if (!linked.ok) return branch
  const { forge, repo } = linked
  const found = await forge.getBranch(repo, branch)
  if (found.ok && !found.branch) return null
  const from = run.buildsOnSha ?? run.baseBranch
  const diff = await forge.compare(repo, from, branch)
  // A failing test on its own is no work.
  return diff.ok && diff.files.every((file) => run.testFiles.includes(file))
    ? null
    : branch
}

/**
 * What a session that waits finished first, for a new one if it is lost. A
 * branch that its provider is not sure of counts only with commits on it.
 */
async function finishedOn(db: Db, run: FixRun, poll: FixerPoll) {
  return (
    run.branch ??
    usableBranch(poll.branch, run) ??
    (poll.unsure?.branch ? leftBehind(db, run, poll.unsure.branch) : null)
  )
}

/** For the next failure, if there is one: what the session did about this one. */
function saidOf(run: FixRun, text: string | undefined) {
  if (!text || returnsOf(run).length === 0) return undefined
  return { said: oneLine(scrub(oneLine(readNote(text) ?? text, 4000)), 800) }
}

/** Whether its session was sent back to complete the question it asked. */
function completing(run: FixRun): boolean {
  const events = timelineOf(run).map((entry) => entry.event)
  const sent = events.lastIndexOf(ABANDON.completing)
  return (
    sent !== -1 &&
    !events.slice(sent + 1).some(
      (event, index, since) =>
        event === ABANDON.asked ||
        event === "Session started" ||
        // It only stopped on the way: it still has the same to do.
        (event === RESUME.resumed &&
          since[index - 1] !== BLOCKED &&
          since[index - 1] !== PERMISSION.asks &&
          since[index - 1] !== LIMIT.stopped),
    )
  )
}

/** What it asked before it was sent back. */
const askedFirst = (run: FixRun): Abandoned => ({
  reason: "needs_person",
  note: run.abandonNote ?? "",
})

/**
 * Its question again, after it was sent back. It may say no more than the
 * form: then the note it had stays with it.
 */
function askedAgain(
  run: FixRun,
  message: string | undefined,
): Abandoned | null {
  const given = readAbandon(message)
  if (given && given.reason !== "needs_person") return given
  const words = given?.note ?? plain((message ?? "").split(/\r\n?|\n/))
  const split = splitForm(words)
  // Not what it was asked for, and no fix either: what it had stands.
  if (!split) return given ?? (readNote(message) ? null : askedFirst(run))
  const had = splitForm(askedFirst(run).note)?.rest ?? askedFirst(run).note
  return readAbandon(
    `${ABANDON_MARK} needs_person\n${given && split.rest ? split.rest : had}\n${ASK_MARK} ${split.form}`,
  )
}

/**
 * A question that nobody could answer from a card goes back to its session,
 * once. False: it could not be sent, so the question stands as it is.
 */
async function sendBack(
  db: Db,
  run: FixRun,
  now: Date,
  { note }: Abandoned,
  poll: FixerPoll,
): Promise<boolean> {
  const { ask, problems: missing } = readSaid(note)
  const problems = [...missing, ...(ask ? wordProblems(ask) : [])]
  if (problems.length === 0 || completing(run)) return false
  // Stored before the call: after a crash during it, nothing is sent twice.
  const sent = await move(
    db,
    run,
    {
      state: "session_running",
      abandonNote: note,
      abandonSaidAt: timeOf(poll.lastMessage?.at),
      startedAt: now,
      heardAt: timeOf(poll.lastMessage?.at) ?? now,
      blockedOn: null,
      error: null,
    },
    now,
    ABANDON.completing,
    oneLine(problems.join("; "), 300),
  )
  // Somebody else moved it: the next pass looks again.
  if (!sent) return true
  await mayAskAgain(db, { fixRunId: run.id }, false)
  const { ok } = await (
    await fixerOf(db, run)
  ).send(run.sessionId!, ABANDON.complete(problems, ASK_RULES.join("\n")))
  if (!ok) await pause(db, sent, now, { reason: "needs_person", note }, poll)
  return true
}

/**
 * Whether its session pushed more of the fix, after it asked a person or
 * (`askedAt` is "any") at all.
 */
async function pushedMore(
  db: Db,
  run: FixRun,
  poll: FixerPoll,
  askedAt: Date | null | "any",
  overdue: boolean,
): Promise<Result<{ pushed: boolean }>> {
  const branch = run.prNumber
    ? run.branch
    : usableBranch(branchToLookFor(poll), run)
  if (!branch || (await othersBranch(db, run, branch))) return NOT_PUSHED
  const linked = await forgeFor(db, run.repoId)
  if (!linked.ok) return NOT_PUSHED
  const work = {
    branch,
    from: run.headSha ?? run.buildsOnSha ?? run.baseBranch,
    // A failing test on its own is never delivered.
    except: run.headSha ? [] : run.testFiles,
  }
  const more =
    askedAt === "any"
      ? await pushedWork(linked, work)
      : await pushedSince(linked, askedAt, work)
  return more.ok || !overdue ? more : NOT_PUSHED
}

/**
 * Comments that came in while the session's provider took no message go in now
 * that its turn ended, before what it did is judged. Null: it goes on with
 * them, or the next pass looks again. Else the run, to be judged as it is.
 */
async function sendMissed(
  db: Db,
  run: FixRun,
  poll: FixerPoll,
  overdue: boolean,
  now: Date,
): Promise<FixRun | null> {
  if (poll.state !== "turn_ended") return run
  if ((await unsentComments(db, run)).length === 0) return run
  const kept = await keepPushed(db, run, now)
  if (!kept) return null
  // Stored before the call: until it says something new, nothing is judged.
  const told = await move(
    db,
    kept,
    {
      state: "session_running",
      startedAt: now,
      heardAt: timeOf(poll.lastMessage?.at) ?? now,
      blockedOn: null,
      error: null,
    },
    now,
  )
  if (!told) return null
  await mayAskAgain(db, { fixRunId: run.id }, false)
  const sent = await sendWaiting(db, told, (comments) =>
    [
      COMMENTS.missed,
      ...comments,
      RESUME.goOn,
      ...(run.prNumber ? [RESUME.samePull] : []),
    ].join("\n\n"),
  )
  if (sent.ok) {
    await move(db, told, {}, now, COMMENTS.sentAfterTurn)
    return null
  }
  const limit = limitInError(sent.message, now)
  if (limit) {
    await noteRefusal(db, fixerIdOf(run), limit, now)
    await move(
      db,
      told,
      { state: "queued", limitedAt: now },
      now,
      LIMIT.stopped,
      LIMIT.stoppedDetail,
    )
    return null
  }
  const { heardAt, startedAt } = run
  const back = await move(db, told, { heardAt, startedAt }, now)
  // It may have arrived, or its turn is not quite over: the next pass looks
  // again. Refused for good, what it did counts.
  const unsure = sent.code === "UNAVAILABLE" || sent.code === "CONFLICT"
  return unsure && !overdue ? null : back
}

/**
 * The session asked Kaido in its last message. It gets the answer, with the
 * comments that came in, and goes on. What it pushed so far is not judged.
 */
async function answerAsked(
  db: Db,
  run: FixRun,
  now: Date,
  call: MessageCall,
  poll: FixerPoll,
  overdue: boolean,
): Promise<void> {
  const branch = branchToLookFor(poll)
  // Archived meanwhile: there is nobody to answer.
  if (poll.state === "gone") {
    return cutShort(db, run, now, BY_MESSAGE.noAnswer, branch)
  }
  const kept = await keepPushed(db, run, now)
  if (!kept) return
  const before = lastAsked(kept)
  // Its provider took no message when this was answered the last time.
  const again = before && !before.sent && before.call === call.id
  const times = timesAsked(kept) + (again ? 0 : 1)
  if (times > MESSAGES_MAX + 1) {
    await cancelAccess(db, run.id, now)
    const note = BY_MESSAGE.tooMany(MESSAGES_MAX)
    return pause(db, kept, now, { reason: "needs_person", note }, poll)
  }
  // Stored before anything is done for it: nothing is done twice.
  const noted = again
    ? kept
    : await move(
        db,
        kept,
        {},
        now,
        BY_MESSAGE.asked,
        BY_MESSAGE.askedWhat(
          call.problem ? [BY_MESSAGE.unread] : kindsOf(call),
          Math.min(times, MESSAGES_MAX),
          MESSAGES_MAX,
        ),
        { call: call.id },
      )
  if (!noted) return
  const left = MESSAGES_MAX - times
  const answers =
    left < 0
      ? [BY_MESSAGE.spent(MESSAGES_MAX)]
      : [
          BY_MESSAGE.answers,
          await answerMessage(db, noted, call, {
            now,
            since: again ? before.at : null,
          }),
          ...(left > 0 ? [BY_MESSAGE.left(left)] : []),
        ]
  // A tool can take a while, and a message wakes a session that was stopped.
  const atWork = await db.fixRun.count({
    where: { id: run.id, state: noted.state, sessionId: run.sessionId },
  })
  if (atWork === 0) return
  const sent = await sendWaiting(db, noted, (comments) =>
    [
      ...answers,
      ...(comments.length > 0 ? [COMMENTS.message, ...comments] : []),
      BY_MESSAGE.goOn,
      ...(run.prNumber ? [RESUME.samePull] : []),
    ].join("\n\n"),
  )
  const limit = sent.ok ? null : limitInError(sent.message, now)
  if (limit) {
    await noteRefusal(db, fixerIdOf(run), limit, now)
    await move(
      db,
      noted,
      { state: "queued", limitedAt: now },
      now,
      LIMIT.stopped,
      LIMIT.stoppedDetail,
    )
    return
  }
  if (!sent.ok && sent.code !== "UNAVAILABLE") {
    // Its turn is not quite over: the next pass sends it.
    if (sent.code === "CONFLICT" && !overdue) return
    return cutShort(db, noted, now, BY_MESSAGE.noAnswer, branch)
  }
  // Without an answer of its provider the message may have arrived. If not,
  // the session stays silent and is given up.
  const on = await move(
    db,
    noted,
    {
      state: "session_running",
      startedAt: now,
      heardAt: timeOf(poll.lastMessage?.at) ?? now,
      blockedOn: null,
      error: sent.ok ? null : sent.message,
    },
    now,
  )
  // Stopped while the message went in, which woke it.
  if (!on) await endSession(db, run, now)
}

async function watchSession(db: Db, run: FixRun, now: Date): Promise<void> {
  const fixer = await fixerOf(db, run)
  const overdue =
    run.startedAt !== null &&
    now.getTime() - run.startedAt.getTime() > SESSION_TIMEOUT_MS
  if (!run.sessionId) return retryOrFail(db, run, now, "The session was lost.")

  const answer = await fixer.poll(run.sessionId)
  if (!answer.ok) {
    if (!overdue) return waitWith(db, run, now, answer.message)
    return giveUp(db, run, now, answer.message)
  }
  const { poll: seen, event, lost: cut } = readLost(run, answer, now)
  if (event) {
    const noted = await move(db, run, {}, now, event)
    if (!noted) return
    run = noted
  }
  const polled = await heardReply(db, { fix: run }, seen, now)
  const fresh = heard(run, apart(polled).poll)
  // Read after the poll: a turn that ended made its calls before that.
  const asked = await askedByCall(db, { fixRunId: run.id })
  const toldAt = await lastSent(db, run.id)
  const isEnd = (text: string) =>
    Boolean(
      readAbandon(text) ||
      readNote(text) ||
      readWait(text) ||
      readMessageCall(text) ||
      readOutside(text),
    )
  const wentOn = async () =>
    fresh ? pushedMore(db, run, polled, asked!.at, overdue) : NOT_PUSHED
  const whole = await withSaid(polled, asked, {
    isEnd,
    pushed: wentOn,
    toldAt,
  })
  if (!whole.ok) return waitWith(db, run, now, whole.message)
  const { poll: heardFrom, told } = apart(whole.poll)
  const joined = await withAsked(heardFrom, asked, {
    allowed: ISSUE_ASKS,
    isEnd,
    completing: completing(run),
    pushed: wentOn,
  })
  if (!joined.ok) return waitWith(db, run, now, joined.message)
  const reported = joined.poll
  const last = reported.lastMessage?.text
  // Its last words are an end Kaido knows.
  const atEnd = Boolean(
    readAbandon(last) ||
    readReproduction(last) ||
    readNote(last) ||
    readWait(last) ||
    readMessageCall(last) ||
    readOutside(last) ||
    (completing(run) && last?.includes(ASK_MARK)),
  )
  const finished = atEnd || told.length > 0
  const since = [toldAt, eventAt(run, LIMIT.stopped)]
  const poll = readQuiet(reported, finished && fresh, since, now)
  // What it pushed without a word can be half of it.
  const lostTurn = cut && !(atEnd && saidAfter(poll, since))
  await noteModel(db, { fix: run }, poll)
  const summary = poll.summary ? oneLine(scrub(poll.summary), 500) : run.summary
  const recorded = await confirmLimit(
    db,
    fixerIdOf(run),
    recordedLimit(poll, now),
    now,
  )
  const ended = poll.state === "turn_ended" || poll.state === "gone"
  // A test counts only with words for how it went.
  const work =
    recorded &&
    ended &&
    fresh &&
    run.step !== "reproduce" &&
    onlyRecorded(poll, finished, now)
      ? await pushedMore(db, run, poll, "any", overdue)
      : NOT_PUSHED
  if (!work.ok) return waitWith(db, run, now, work.message)
  const limit = await confirmLimit(
    db,
    fixerIdOf(run),
    ended && fresh ? endedOnLimit(poll, finished || work.pushed, now) : null,
    now,
  )
  if (limit) {
    const kept = await keepPushed(db, run, now)
    return kept ? hold(db, kept, now, limit) : undefined
  }
  if (ended && fresh && last) await noteTurnEnd(db, { fixRunId: run.id }, now)
  // Right after it was woken, its record can still be the one from before.
  const tells =
    (ended && fresh) ||
    (poll.state === "working" &&
      run.startedAt !== null &&
      now.getTime() - run.startedAt.getTime() >= PROOF_MS)
  if (recorded && tells) {
    // It finished, or waits in there for the reset: no new ones for now.
    await noteLimit(db, fixerIdOf(run), recorded, run.startedAt, now)
  } else if (!recorded && (tells || poll.state === "blocked")) {
    await sessionWorks(db, fixerIdOf(run), run.startedAt, now)
  }
  // Before anything is judged: what came in while it started.
  if (poll.state === "blocked" || poll.state === "working") {
    if (!overdue) {
      await deliverWaiting(db, run)
      await tellConfidential(db, run)
      await tellChange(db, run)
    }
  }

  if (poll.state === "blocked" && poll.permission) {
    await onPermission(
      db,
      run,
      poll.permission,
      now,
      async ({ person }, entry) => {
        const moved = await move(
          db,
          run,
          {
            ...(person
              ? { state: "blocked", blockedOn: PERMISSION.waits }
              : { state: "session_running", blockedOn: null }),
            // The time it waited for a person does not count.
            ...(!person && run.state === "blocked" ? { startedAt: now } : {}),
            summary,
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
    await move(
      db,
      run,
      { state: "blocked", blockedOn, summary, error: null },
      now,
      run.state === "blocked" ? undefined : BLOCKED,
      blockedOn,
    )
    return
  }
  if (poll.state === "working") {
    if (run.state === "blocked") {
      await move(
        db,
        run,
        { state: "session_running", blockedOn: null, summary, startedAt: now },
        now,
        RESUME.resumed,
      )
    } else if (recorded) {
      // Its time does not run while the account is out of usage.
      await move(db, run, { summary, startedAt: now, error: null }, now)
    } else if (overdue) {
      const works = await stopSession(db, run)
      await giveUp(
        db,
        run,
        now,
        works ? LEFT.tooLong : "The session ran too long.",
        branchToLookFor(poll),
      )
    } else {
      await move(db, run, { summary, error: null }, now)
    }
    return
  }

  // The turn that ended is the one before it was resumed.
  if (!fresh) {
    const lost =
      poll.state === "gone" ||
      now.getTime() - (run.startedAt ?? now).getTime() > UNHEARD_MS
    // Refused again without a word, or in the same words.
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
    if (lost && again) return hold(db, run, now, again)
    // It only had to say its question better: that one stands.
    if (lost && completing(run)) {
      const form = asked?.ask && `${ASK_MARK} ${JSON.stringify(asked.ask)}`
      const again = form ? askedAgain(run, form) : null
      return pause(db, run, now, again ?? askedFirst(run), poll)
    }
    if (lost && cut) {
      const branch = branchToLookFor(poll)
      return cutShort(db, run, now, FIXERS.turnLost, branch)
    }
    if (lost && lastAsked(run)) {
      const branch = branchToLookFor(poll)
      return cutShort(db, run, now, BY_MESSAGE.silent, branch)
    }
    return lost ? notResumed(db, run, now, RESUME.silent) : undefined
  }

  const handover = await readHandover(db, run, told, last)
  const findings = await keepFindings(db, { fix: run }, handover.told, now)
  const line = await toldLine(db, findings)
  if (line) {
    const noted = await move(db, run, {}, now, FINDING.noted, line)
    if (!noted) return
    run = noted
  }
  // The session that follows it gets the comments in its task.
  if (lostTurn) {
    const branch = branchToLookFor(poll)
    return cutShort(db, run, now, FIXERS.turnLost, branch, last)
  }
  const call = run.step === "fix" ? readMessageCall(last) : null
  if (call) return answerAsked(db, run, now, call, poll, overdue)
  // One that is lost after it finished is not waited for to take them.
  const missed = await sendMissed(db, run, poll, overdue || cut, now)
  if (!missed) return
  run = missed
  const said = saidOf(run, last)
  const asks = readWait(last)
  if (asks?.until === "answered") {
    const kept = await keepPushed(db, run, now)
    if (!kept) return
    const branch = await finishedOn(db, kept, poll)
    if (await waitForTools(db, kept, asks, branch, now)) return
    run = kept
  }
  // It ended its turn without what it asked for.
  await cancelAccess(db, run.id, now)
  // The turn ended, or the session was archived. A question pauses the run,
  // whatever is on its branch by then.
  const abandoned = completing(run)
    ? askedAgain(run, poll.lastMessage?.text)
    : readAbandon(poll.lastMessage?.text)
  if (abandoned && handover.words) {
    abandoned.note = `${handover.words}\n${abandoned.note}`
  }
  if (abandoned && handover.to) {
    const { at } = poll.lastMessage ?? {}
    return abandon(db, run, now, abandoned, at, {
      to: handover.to,
      left: await leftBehind(db, run, branchToLookFor(poll)),
    })
  }
  if (abandoned?.reason === "needs_person" && !run.reproduceOnly) {
    const kept = await keepPushed(db, run, now)
    if (!kept) return
    if (handover.move) {
      // Kaido asks it in its own words, so nothing is sent back.
      const note = moveNote(handover.move, abandoned.note)
      return pause(db, kept, now, { ...abandoned, note }, poll)
    }
    const found = await issueToWaitFor(db, { fix: kept }, findings, now)
    if (!found) {
      if (
        !findings.some(
          ({ finding, wait }) => wait && finding.held === "no_repo",
        ) &&
        (await sendBack(db, kept, now, abandoned, poll))
      )
        return
      return pause(db, kept, now, abandoned, poll)
    }
    await waitForIssue(
      db,
      kept,
      found.issue,
      {
        package: found.package,
        note: abandoned.note,
        saidAt: timeOf(poll.lastMessage?.at),
        // What it finished first, for a new session if this one is lost.
        branch: await finishedOn(db, kept, poll),
      },
      now,
    )
    return
  }
  // Else, what did it push? A branch with changes counts whatever it said;
  // without one it may have abandoned.
  if (run.step === "reproduce") {
    return reproductionEnded(db, run, now, poll, overdue)
  }
  const waitsFor = readOutside(last)
  const outside =
    waitsFor !== null && (await rerunsIn(db, run)) ? waitsFor : null
  const nothing = async (reason: string, unknown = false) => {
    if (abandoned && !run.prNumber) {
      return abandon(db, run, now, abandoned, poll.lastMessage?.at)
    }
    if (outside !== null && !run.prNumber) {
      return waitOutside(db, run, now, outside)
    }
    const wait = run.prNumber ? null : readWait(last)
    // Another fix is only beside it where there are several at once.
    return wait &&
      (wait.until === "live" ||
        wait.until === "settled" ||
        wait.until === "answered" ||
        (await severalAtOnce(db, run)))
      ? waitFor(db, run, now, wait)
      : unknown
        ? forgeTrouble(db, run, now, FIXERS.pushUnknown, overdue)
        : retryOrFail(db, run, now, reason, last)
  }
  const branch = run.prNumber
    ? run.branch
    : usableBranch(branchToLookFor(poll), run)
  if (!branch || (await othersBranch(db, run, branch))) {
    // It may have finished: another session would do the same work again.
    return nothing("No branch was pushed.", !branch && Boolean(poll.unsure))
  }
  const linked = await forgeFor(db, run.repoId)
  if (!linked.ok) return forgeTrouble(db, run, now, linked.message, overdue)
  const found = await linked.forge.getBranch(linked.repo, branch)
  if (!found.ok) return forgeTrouble(db, run, now, found.message, overdue)
  if (!found.branch) {
    return (await mergedAlready(db, run, now, linked, branch, overdue, last))
      ? undefined
      : nothing("No branch was pushed.")
  }
  const { sha } = found.branch
  if (run.prNumber && sha === run.headSha) {
    if (outside !== null) return waitOutside(db, run, now, outside)
    // Answered in words, or nothing was asked: nothing new to check. Where
    // Kaido merges, the checks still decide.
    await move(
      db,
      run,
      {
        state: afterTurn(run),
        summary,
        blockedOn: null,
        error: null,
        // Another wait counts from its own start.
        ...NOT_OUTSIDE,
      },
      now,
      RESUME.noCommits,
      undefined,
      said,
    )
    return
  }
  const diff = await linked.forge.compare(linked.repo, run.baseBranch, branch)
  if (!diff.ok) return forgeTrouble(db, run, now, diff.message, overdue)
  if (diff.files.length === 0) {
    return (await mergedAlready(db, run, now, linked, branch, overdue, last))
      ? undefined
      : nothing("The branch has no changes.")
  }
  // A failing test on its own is never delivered. Not compared with the test's
  // commit: after a merge of the base branch, that has all the base's too.
  if (run.testSha && diff.files.every((file) => run.testFiles.includes(file))) {
    return nothing("Nothing was changed beyond the failing test.")
  }
  // Nor is another fix's work that it only took over.
  let own = diff
  if (run.buildsOnSha) {
    const since = await linked.forge.compare(
      linked.repo,
      run.buildsOnSha,
      branch,
    )
    if (!since.ok) return forgeTrouble(db, run, now, since.message, overdue)
    if (since.files.length === 0) return nothing(WAIT.nothingAdded)
    own = since
  }
  const pushed = mergesInto(run)
    ? await known(db, run, linked, sha, true)
    : { ok: true as const, ours: true }
  if (!pushed.ok) return forgeTrouble(db, run, now, pushed.message, overdue)
  await move(
    db,
    run,
    {
      state: "branch_pushed",
      branch,
      ...(pushed.ours ? { headSha: sha } : {}),
      summary,
      mergeNote: readNote(poll.lastMessage?.text) ?? run.mergeNote,
      blockedOn: null,
      error: null,
      // Another commit is judged anew.
      ...NOT_OUTSIDE,
    },
    now,
    PUSHED,
    `${own.files.length} file${own.files.length === 1 ? "" : "s"}, +${own.additions} −${own.deletions}`,
    pushed.unsigned ? { ...said, unsignedSha: sha } : said,
  )
}

/**
 * Somebody merged the session's branch before Kaido had a pull request for it:
 * then it is gone, or has no changes left. True: the run was seen to.
 */
async function mergedAlready(
  db: Db,
  run: FixRun,
  now: Date,
  { forge, repo }: Forge,
  branch: string,
  overdue: boolean,
  said: string | undefined,
): Promise<boolean> {
  // One that Kaido knows of is followed by its number.
  if (run.prNumber) return false
  const found = await forge.findPullRequest(repo, branch)
  if (!found.ok) {
    await forgeTrouble(db, run, now, found.message, overdue)
    return true
  }
  const pr = found.pullRequest
  if (!pr?.merged || ![run.baseBranch, run.targetBranch].includes(pr.base)) {
    return false
  }
  const mergeNote = readNote(said) ?? run.mergeNote
  await merged(
    db,
    { ...run, branch, mergeNote },
    now,
    pr,
    `Merged into ${pr.base}`,
  )
  return true
}

async function severalAtOnce(db: Db, run: FixRun): Promise<boolean> {
  const repo = await db.repo.findUniqueOrThrow({ where: { id: run.repoId } })
  return repo.parallelFixes > 1
}

/**
 * The session depends on another fix, an issue or a pull request. It is kept,
 * gives its place away, and goes on when `endWaits`, `endIssueWaits` or
 * `endPullWaits` says so. A wait that is not possible, or over already, sends
 * it on in its next turn.
 */
async function waitFor(db: Db, run: FixRun, now: Date, wait: Wait) {
  if (wait.until === "live" && (await waitForNamed(db, run, wait, now))) return
  if (wait.until === "settled" && (await waitForPull(db, run, wait, now)))
    return
  const other =
    wait.until === "live" ||
    wait.until === "settled" ||
    wait.until === "answered"
      ? null
      : wait
  const target = other && (await waitTarget(db, run, other))
  if (target && (await waitForHanded(db, run, target, other, now))) return
  const refused = timelineOf(run).filter(
    (entry) => entry.event === WAIT.refused,
  ).length
  if (!target && refused >= MAX_WAITS) {
    return retryOrFail(db, run, now, WAIT.again)
  }
  const waits = other && target && !waitIsOver(target, other.until)
  await move(
    db,
    run,
    {
      state: "queued",
      waitingForId: waits ? target.id : null,
      waitUntil: other && target ? other.until : null,
      waitNote: wait.note,
      waitingSince: now,
      ...(target ? { waitedFor: [...run.waitedFor, target.id] } : {}),
      blockedOn: null,
      error: null,
    },
    now,
    waits ? WAIT.waits(other.issueNumber) : WAIT.refused,
    oneLine(wait.note, 300),
  )
}

async function seenOutside(db: Db, run: FixRun): Promise<Seen> {
  if (!run.prNumber) return lookAtMain(db, run)
  const linked = await forgeFor(db, run.repoId)
  if (!linked.ok) return { state: "pending" }
  const repo = await db.repo.findUniqueOrThrow({ where: { id: run.repoId } })
  // Where a person merges, all of them count.
  const required = mergesInto(run) ? repo.requiredChecks : []
  return lookAtPull(linked, run, required, repo)
}

/**
 * The session did what it can: something outside the code has to pass. It is
 * kept, gives its place away, and nobody is asked.
 */
async function waitOutside(db: Db, run: FixRun, now: Date, note: string) {
  const waits = await move(
    db,
    run,
    {
      state: "waiting_outside",
      ...startWait(run, note, await knownFailure(db, run), now),
      blockedOn: null,
      error: null,
    },
    now,
    OUTSIDE.waits,
    note,
  )
  if (waits) await forgetVerdict(db, { fixRunId: run.id })
  if (waits && (await unsentComments(db, waits)).length > 0) {
    await resumeRun(db, waits, RESUME.waited, now)
  }
}

/** The checks go on being its pull request's: judged, merged or left open. */
async function outsideOver(db: Db, run: FixRun, now: Date, event: string) {
  await move(
    db,
    run,
    {
      state: afterTurn(run),
      ...NOT_OUTSIDE,
    },
    now,
    event,
  )
}

/**
 * Did what it waits for pass? The same failure goes back to the session after
 * a while, longer each time, and another one at once. A main branch that passes
 * closes the issue, and so ends the run (lib/core/main/issue.ts).
 */
async function watchOutside(db: Db, run: FixRun, now: Date): Promise<void> {
  if (run.prNumber) {
    if (now.getTime() - +run.updatedAt < LOOK_EVERY_MS) return
    const linked = await forgeFor(db, run.repoId)
    const own = linked.ok ? await ownPull(run, linked) : null
    if (own?.ok && own.pr.merged) {
      return pullRequestMerged(db, {
        repoId: run.repoId,
        prNumber: run.prNumber,
      })
    }
    if (own?.ok && own.pr.state === "closed") {
      return cancel(db, run, now, CLOSED_UNMERGED)
    }
  }
  if (await issueClosed(db, run)) {
    return run.prNumber
      ? outsideOver(db, run, now, WAIT.issueClosed)
      : cancel(db, run, now, WAIT.issueClosed)
  }
  const seen = await seenOutside(db, run)
  if (seen.state === "passed") {
    return run.prNumber ? outsideOver(db, run, now, OUTSIDE.passed) : undefined
  }
  const { step, failureKey } = afterLook(run, seen, now)
  if (step === "ask") return askAfterWait(db, run, now, seen)
  if (step === "wait" || seen.state !== "failed") {
    await move(db, run, { failureKey }, now)
    return
  }
  const facts = failed(seen.checks)
  // Another failure of its pull request comes back like any other. Where it
  // may not, or its trust is gone, its checks are judged as they are.
  const back = step === "other" && run.prNumber !== null
  if (
    (run.prNumber && (await lostTrust(db, run))) ||
    (back && mayNotReturn(run, facts.failed))
  ) {
    return outsideOver(db, run, now, RESUME.rechecked)
  }
  await resumeRun(
    db,
    run,
    back ? CHECKS.sentBack : OUTSIDE[step],
    now,
    { failureKey },
    saidBriefly(seen.checks),
    back ? facts : undefined,
  )
}

/**
 * It has waited too long, or may not try again: a person is asked, and told
 * what to look at.
 */
async function askAfterWait(db: Db, run: FixRun, now: Date, seen: Seen) {
  const failed = seen.state === "failed"
  const url = (failed && seen.checks[0]?.url) || (await outsideUrl(db, run))
  const over = failed && seen.over ? OUTSIDE.over[seen.over] : null
  const note =
    over?.note(run.outsideTries, url) ??
    OUTSIDE.question(run.outsideNote ?? OUTSIDE.noReason, url, failed)
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: run.issueId },
    select: { publicSummary: true, title: true },
  })
  const summary = issue.publicSummary ?? issue.title ?? OUTSIDE.summary
  const ask = { summary: oneLine(summary, 400), ...(over?.ask ?? OUTSIDE.ask) }
  const event = over?.event ?? OUTSIDE.tooLong
  const noted = await move(db, run, NOT_OUTSIDE, now, event)
  const paused =
    noted &&
    (await move(
      db,
      noted,
      {
        state: "paused",
        abandonReason: "needs_person",
        abandonNote: `${note}\n${ASK_MARK} ${JSON.stringify(ask)}`,
        abandonSaidAt: now,
        outcome: ABANDON.waiting,
      },
      now,
      ABANDON.asked,
      ask.question,
    ))
  if (paused) await settle(db, paused)
}

/**
 * A reproducing session ended its turn. A failing test counts only when the
 * session says so and pushed it, and it may not touch protected files.
 */
async function reproductionEnded(
  db: Db,
  run: FixRun,
  now: Date,
  poll: FixerPoll,
  overdue: boolean,
): Promise<void> {
  const message = poll.lastMessage?.text
  const abandoned = readAbandon(message)
  const said = readReproduction(message)
  if (!said && !abandoned) {
    return retryOrFail(
      db,
      run,
      now,
      "The session did not say how it went.",
      message,
    )
  }
  if (said?.result === "not_reproduced") {
    return afterTest(db, run, now, {
      testResult: "not_reproduced",
      testNote: said.note,
    })
  }
  const nothing = () =>
    abandoned
      ? abandon(db, run, now, abandoned, poll.lastMessage?.at)
      : retryOrFail(db, run, now, "No test was pushed.", message)
  const branch = usableBranch(branchToLookFor(poll), run)
  if (!branch && poll.unsure && !abandoned) {
    return forgeTrouble(db, run, now, FIXERS.pushUnknown, overdue)
  }
  if (!branch || (await othersBranch(db, run, branch))) return nothing()
  const linked = await forgeFor(db, run.repoId)
  if (!linked.ok) return forgeTrouble(db, run, now, linked.message, overdue)
  const found = await linked.forge.getBranch(linked.repo, branch)
  if (!found.ok) return forgeTrouble(db, run, now, found.message, overdue)
  if (!found.branch) return nothing()
  const diff = await linked.forge.compare(linked.repo, run.baseBranch, branch)
  if (!diff.ok) return forgeTrouble(db, run, now, diff.message, overdue)
  if (diff.files.length === 0) return nothing()
  // As for a fix: what was pushed counts over an abandon, so nothing closes.
  if (!said) {
    return retryOrFail(
      db,
      run,
      now,
      "The session did not say how it went.",
      message,
    )
  }
  const checked = await guard(db, run, linked, branch)
  if (!checked.ok) {
    return forgeTrouble(db, run, now, checked.message, overdue)
  }
  if (checked.violation) {
    return afterTest(db, run, now, {
      testResult: "not_reproduced",
      testNote: said.note,
      unused: `The test could not be used. ${checked.violation}`,
    })
  }
  return afterTest(db, run, now, {
    testResult: "reproduced",
    testNote: said.note,
    testBranch: branch,
    testSha: found.branch.sha,
    testFiles: diff.files,
  })
}

/** The run ends here, or goes on to the fix in a new session. */
async function afterTest(
  db: Db,
  run: FixRun,
  now: Date,
  {
    unused,
    ...test
  }: {
    testResult: "reproduced" | "not_reproduced"
    testNote: string
    /** Why a test that was pushed is not used, in Kaido's words. */
    unused?: string
    testBranch?: string
    testSha?: string
    testFiles?: string[]
  },
) {
  const found = test.testResult === "reproduced"
  const event = found ? "Reproduced" : "Not reproduced"
  const detail = unused ?? test.testNote
  const { onlyReproduced } = await db.repo.findUniqueOrThrow({
    where: { id: run.repoId },
  })
  if (run.reproduceOnly || (!found && onlyReproduced)) {
    const done = await move(
      db,
      run,
      {
        ...test,
        state: found ? "reproduced" : "not_reproduced",
        outcome: event,
        blockedOn: null,
        error: unused ?? null,
      },
      now,
      event,
      detail,
    )
    if (done) await settle(db, done)
    return
  }
  const next = await move(
    db,
    run,
    {
      ...test,
      state: "starting",
      step: "fix",
      testTaskText: run.taskText,
      taskText: null,
      attempts: 0,
      sessionId: null,
      sessionUrl: null,
      summary: null,
      blockedOn: null,
      error: null,
    },
    now,
    event,
    detail,
  )
  if (next) await archiveSession(db, run)
}

/**
 * The run waits and its session is kept, so that it can go on where it was.
 * `reason` says for what; `resumeRun` lets it go on.
 */
async function pause(
  db: Db,
  run: FixRun,
  now: Date,
  { reason, note }: Abandoned,
  poll: FixerPoll,
) {
  const { advice, draft } = readSaid(note)
  const paused = await move(
    db,
    run,
    {
      state: "paused",
      abandonReason: reason,
      abandonNote: note,
      abandonSaidAt: timeOf(poll.lastMessage?.at),
      // What it finished first, for a new session if this one is lost.
      branch: await finishedOn(db, run, poll),
      outcome: ABANDON.waiting,
      blockedOn: null,
      error: null,
      ...NOT_OUTSIDE,
    },
    now,
    ABANDON.asked,
    oneLine(
      advice
        ? `${ABANDON.advises[advice.reason]} ${advice.why}`
        : (draft.question ?? note),
      300,
    ),
    saidOf(run, note),
  )
  if (paused) await settle(db, paused)
}

/** The session ended without a change, and said which of the reasons. */
async function abandon(
  db: Db,
  run: FixRun,
  now: Date,
  { reason, note }: Abandoned,
  saidAt: string | undefined,
  /** The repository its issue goes to instead, and the branch it leaves. */
  { to: handTo, left }: { to: string | null; left: string | null } = {
    to: null,
    left: null,
  },
) {
  const label = handTo ?? ABANDON.reason[reason]
  const asked = reason === "needs_person"
  const done = await move(
    db,
    run,
    {
      state: "abandoned",
      abandonReason: reason,
      abandonNote: handTo ? handoverNote(handTo, note) : note,
      abandonSaidAt: timeOf(saidAt),
      ...(left ? { branch: left } : {}),
      outcome: handTo
        ? HANDOVER.ended(handTo)
        : asked
          ? ABANDON.waiting
          : ABANDON.outcome(label),
      blockedOn: null,
      error: null,
    },
    now,
    handTo ? HANDOVER.event : ABANDON.timeline,
    // The note is shown whole beside the timeline: here a line of it will do.
    [
      `${label}: ${oneLine(note, 300)}`,
      ...(left ? [HANDOVER.left(left)] : []),
    ].join("\n"),
  )
  if (done) await settle(db, done)
}

async function forgeTrouble(
  db: Db,
  run: FixRun,
  now: Date,
  message: string,
  giveUp: boolean,
) {
  return giveUp ? fail(db, run, now, message) : waitWith(db, run, now, message)
}

/** Past this long after `event`, a refusing forge ends the run. */
function stuck(run: FixRun, event: string, now: Date, limit: number) {
  const since = eventAt(run, event)
  return since !== null && now.getTime() - since.getTime() > limit
}

/** Why the change may not be merged by Kaido, or null. */
async function guard(
  db: Db,
  run: FixRun,
  { forge, repo }: Forge,
  branch: string,
): Promise<
  | {
      ok: true
      violation: string | null
      files: string[]
      changes?: ForgeFileChange[]
      /** What it was compared with. */
      from?: string
    }
  | { ok: false; message: string }
> {
  const stored = await db.repo.findUniqueOrThrow({
    where: { id: run.repoId },
  })
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: run.issueId },
    select: { mainBranch: true },
  })
  const protectedPaths = protectedFor(
    run,
    stored.protectedPaths,
    issue.mainBranch,
  )
  if (protectedPaths.length === 0) {
    return { ok: true, violation: null, files: [] }
  }
  // After a conflict its branch holds the target branch too: what is not there
  // yet is the run's own, and what it took back from it.
  const from = tookOver(run) ?? run.baseBranch
  const diff = await forge.compare(repo, from, branch)
  if (!diff.ok && diff.code !== "TOO_LARGE") {
    return { ok: false, message: diff.message }
  }
  if (!diff.ok || diff.files.length >= COMPARE_LIMIT) {
    return {
      ok: true,
      violation: "The change is too large to check for protected files.",
      files: [],
    }
  }
  const isProtected = picomatch(protectedPaths, { dot: true })
  const hit = diff.files.filter((file) => isProtected(file))
  return {
    ok: true,
    violation:
      hit.length > 0
        ? oneLine(`It changes protected files: ${hit.join(", ")}`)
        : null,
    files: hit,
    changes: diff.changes,
    from,
  }
}

/**
 * The same for a run that is about to be delivered: where the repository allows
 * it, a change to workflows is a reason for a person only where the model finds
 * harm in it. It is asked in work a person wanted, as only there the task lets a
 * session make one. `asks`: what is wrong with it. `workflows`: Kaido may merge
 * workflow files with it. There a change to what a workflow runs is judged too.
 * One that a person had already stays theirs, fine or not, and is told the same
 * again.
 */
async function guardMerge(
  db: Db,
  run: FixRun,
  linked: Forge,
  branch: string,
): Promise<
  | {
      ok: true
      violation: string | null
      files: string[]
      asks: string | null
      workflows: boolean
    }
  | { ok: false; message: string }
> {
  const checked = await guard(db, run, linked, branch)
  if (!checked.ok) return checked
  const { violation, files, changes, from } = checked
  const asIs = { ok: true as const, violation, files, asks: null }
  const stays = staysForPerson(run)
  if (
    (!mergesInto(run) && !stays) ||
    !files.every(isCi) ||
    (violation && !files.length)
  ) {
    return { ...asIs, workflows: false }
  }
  const { judgeWorkflows, mergeWorkflows } = await db.repo.findUniqueOrThrow({
    where: { id: run.repoId },
    select: { judgeWorkflows: true, mergeWorkflows: true },
  })
  if (!judgeWorkflows || !mergeWorkflows || from === undefined) {
    return { ...asIs, workflows: false }
  }
  const change = { ...linked, base: from, head: branch }
  if (files.length === 0) {
    // Whoever wanted the work: what a workflow runs can have its secrets.
    const scripts = await judgeScripts(db, run.repoId, change, changes)
    if (!scripts.ok) return scripts
    if (!scripts.found) return { ...asIs, workflows: false }
    const asks = WORKFLOW_JUDGE.asks(scripts.found.why)
    return {
      ok: true,
      violation: `${WORKFLOW_JUDGE.runs} ${asks}`,
      files: scripts.found.files,
      asks,
      workflows: false,
    }
  }
  const wanted =
    run.trustedPerson !== null ||
    (run.verdictId !== null &&
      (await db.verdict.count({
        where: { id: run.verdictId, source: "human" },
      })) > 0)
  if (!wanted) return { ...asIs, workflows: false }
  const answer = await judgeWorkflowChange(db, run.repoId, change, changes)
  if (!answer.ok) return answer
  const { judged } = answer
  if (judged.fine) {
    return stays
      ? { ...asIs, workflows: false }
      : { ...asIs, violation: null, workflows: true }
  }
  const asks = WORKFLOW_JUDGE.asks(judged.why)
  return {
    ...asIs,
    violation: `${violation}. ${asks}`,
    asks,
    workflows: false,
  }
}

async function words(db: Db, run: FixRun) {
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: run.issueId },
  })
  const { private: isPrivate } = await db.repo.findUniqueOrThrow({
    where: { id: run.repoId },
    select: { private: true },
  })
  // What it says was written for the readers of another repository.
  const kept =
    isPrivate !== true && (await fromPrivateRepo(db, issue.id, run.repoId))
  // The reviewer wrote the title after reading every report.
  const title =
    issue.title && !run.trustedPerson && !issue.confidential && !kept
      ? inert(oneLine(scrub(issue.title), 150))
      : ""
  // It says what was wrong: the team reads it on the run.
  const note = issue.confidential ? null : run.mergeNote
  return {
    title: title
      ? `Fix: ${title} (Kaido issue ${issue.number})`
      : `Fix Kaido issue ${issue.number}`,
    // The same for a confidential issue: other words would mark it.
    body: `Kaido fix run ${run.number} for Kaido issue ${issue.number}. The change was written by a coding agent from ${run.trustedPerson ? "a trusted request" : "reports"}: review it as such.`,
    note:
      note &&
      (kept || (await namesPrivate(db, run, note))
        ? RUNS.noteKept(run.number)
        : noteSection(note)),
  }
}

async function issueClosed(db: Db, run: FixRun): Promise<boolean> {
  const { status } = await db.issue.findUniqueOrThrow({
    where: { id: run.issueId },
    select: { status: true },
  })
  return status === "closed"
}

/** The run's own pull request, by its number: its branch can have another. */
async function ownPull(
  run: FixRun,
  { forge, repo }: Forge,
): Promise<
  | { ok: true; pr: ForgePullRequest; mergeable: boolean | null }
  | { ok: false; message: string }
> {
  const found = await forge.getPullRequest(repo, run.prNumber!)
  if (!found.ok) return found
  const { state, merged, head, base, mergeable } = found.pullRequest
  const pr = { number: run.prNumber!, url: run.prUrl!, state, merged }
  return { ok: true, pr: { ...pr, head, base }, mergeable }
}

/** The branch's pull request into `base`, opened if there is none. */
async function pullRequestInto(
  db: Db,
  run: FixRun,
  { forge, repo }: Forge,
  branch: string,
  base: string,
  extra?: { note: string; labels: string[] },
): Promise<
  | { ok: true; pr: ForgePullRequest; isNew: boolean }
  | { ok: false; message: string }
> {
  const own = run.prNumber ? await ownPull(run, { forge, repo }) : null
  if (own && !own.ok) return own
  let existing = own?.pr ?? null
  if (existing?.base !== base) {
    const found = await forge.findPullRequest(repo, branch, base)
    if (!found.ok) return { ok: false, message: found.message }
    existing = found.pullRequest
  }
  if (
    existing &&
    existing.base === base &&
    (existing.merged || existing.state === "open")
  ) {
    if (extra) {
      const labelled = await forge.addLabels(
        repo,
        existing.number,
        extra.labels,
      )
      if (!labelled.ok) return { ok: false, message: labelled.message }
    }
    return { ok: true, pr: existing, isNew: false }
  }
  const { title, body, note } = await words(db, run)
  const opened = await forge.openPullRequest(repo, {
    head: branch,
    base,
    title,
    // What a person has to do comes first.
    body: [extra?.note, body, note].filter(Boolean).join("\n\n"),
    labels: extra?.labels,
  })
  return opened.ok
    ? { ok: true, pr: opened.pullRequest, isNew: true }
    : { ok: false, message: opened.message }
}

/**
 * The run ended while its pull request was being opened: the issue was closed,
 * or a person stopped it. What was opened just now is closed again. Where that
 * fails, or it was there before, the run keeps its number, so that Kaido still
 * knows whose it is.
 */
async function endedMeanwhile(
  db: Db,
  run: FixRun,
  { forge, repo }: Forge,
  { pr, isNew }: { pr: ForgePullRequest; isNew: boolean },
) {
  const current = await db.fixRun.findUnique({ where: { id: run.id } })
  if (current?.state !== "cancelled" || current.prNumber === pr.number) return
  if (isNew && (await forge.closePullRequest(repo, pr.number)).ok) return
  await db.fixRun.updateMany({
    where: { id: run.id, prNumber: null },
    data: { prNumber: pr.number, prUrl: pr.url },
  })
}

const FOR_PERSON = "Pull request for a person"

/** The protected files a person looks at, and what Kaido says about them. */
type ProtectedChange = { files: string[]; asks: string | null }

/**
 * A pull request to the base branch that only a person merges. `ciState` says
 * whether a comment may let Kaido merge it after all (`resumeRun`).
 */
async function forHuman(
  db: Db,
  run: FixRun,
  now: Date,
  linked: Forge,
  reason: string,
  failing: ForgeCheckRun[] = [],
  ciState: string | null = null,
  { files: protectedFiles, asks }: ProtectedChange = { files: [], asks: null },
): Promise<{ ok: true } | { ok: false; message: string }> {
  const links = failing
    .map((check) => `- ${oneLine(check.name, 100)}: ${check.url ?? "no link"}`)
    .join("\n")
  // The reason can hold what an agent wrote: the team reads it on the run.
  const why = (await isConfidential(db, run))
    ? "Needs a person."
    : `Needs a person: ${inert(reason)}`
  // Nothing is opened for a closed issue: what is there stays for a person.
  const closed = await issueClosed(db, run)
  if (closed && run.prNumber === null) {
    await cancel(db, run, now, RESUME.closed)
    return { ok: true }
  }
  const opened = closed
    ? { isNew: false, ...(await ownPull(run, linked)) }
    : await pullRequestInto(
        db,
        run,
        linked,
        run.branch!,
        tookOver(run) ?? run.baseBranch,
        {
          note: [why, links].filter(Boolean).join("\n"),
          labels: [NEEDS_HUMAN_LABEL],
        },
      )
  if (!opened.ok) return opened
  // The one into the target branch must not be merged either.
  if (run.prNumber && run.prNumber !== opened.pr.number) {
    await linked.forge.addLabels(linked.repo, run.prNumber, [NEEDS_HUMAN_LABEL])
  }
  const done = await move(
    db,
    run,
    {
      state: "pr_for_human",
      prNumber: opened.pr.number,
      prUrl: opened.pr.url,
      ciState,
      protectedFiles,
      protectedWhy: protectedFiles.length
        ? [readProtectedWhy(run.mergeNote), asks].filter(Boolean).join(" ") ||
          null
        : null,
      outcome: reason,
      blockedOn: null,
      error: null,
    },
    now,
    FOR_PERSON,
    failing[0]?.url ? `${reason} ${failing[0].url}` : reason,
  )
  if (!done) await endedMeanwhile(db, run, linked, opened)
  if (done) {
    await settle(db, done)
    // Written while the checks ran, when no session was listening.
    if (
      done.sessionId &&
      (await unsentComments(db, done)).length > 0 &&
      !(await issueClosed(db, done))
    ) {
      await resumeRun(db, done, RESUME.waited, now)
    }
  }
  return { ok: true }
}

async function merged(
  db: Db,
  run: FixRun,
  now: Date,
  pr: ForgePullRequest,
  detail: string,
) {
  const done = await move(
    db,
    run,
    {
      state: "merged",
      branch: run.branch,
      mergeNote: run.mergeNote,
      prNumber: pr.number,
      prUrl: pr.url,
      outcome: detail,
      error: null,
    },
    now,
    "Merged",
    detail,
  )
  if (done) await settle(db, done)
}

/**
 * The run's work contains another fix's pull request. That one merges first:
 * else this one would bring it in with itself. Then its last commit is merged
 * in, as it may have dropped what this one took over, and then the base branch,
 * so that only the run's own change is left to judge. Null: not now, or a
 * person has it.
 */
async function afterFirst(
  db: Db,
  run: FixRun,
  now: Date,
  linked: Forge,
  giveUp: boolean,
): Promise<FixRun | null> {
  const first = await firstPull(db, run)
  if (!first.ok) {
    await forgeTrouble(db, run, now, first.message, giveUp)
    return null
  }
  if (first.state === "open") {
    const { issue } = await db.fixRun.findUniqueOrThrow({
      where: { id: run.buildsOnId! },
      select: { issue: { select: { number: true } } },
    })
    await move(
      db,
      run,
      {
        waitingForId: run.buildsOnId,
        waitUntil: "merged",
        waitingSince: now,
        error: null,
      },
      now,
      WAIT.held,
      WAIT.heldDetail(issue.number),
    )
    return null
  }
  if (first.state === "closed") {
    // Refused code is in it, so nothing of it is kept.
    const again = await move(
      db,
      run,
      {
        state: "queued",
        attempts: 0,
        sessionId: null,
        sessionUrl: null,
        branch: null,
        headSha: null,
        summary: null,
        mergeNote: null,
        buildsOnId: null,
        buildsOnSha: null,
        waitUntil: null,
        waitingSince: now,
        error: null,
      },
      now,
      WAIT.restarted,
      WAIT.restartedDetail,
    )
    if (again) await archiveSession(db, run)
    return null
  }
  // While `buildsOnSha` is set nothing here is merged by Kaido, so it is only
  // cleared once everything was brought in.
  const toHuman = async (reason: string) => {
    const result = await forHuman(db, run, now, linked, reason)
    if (!result.ok) await forgeTrouble(db, run, now, result.message, giveUp)
    return null
  }
  const last = await bringLast(db, run, linked)
  if (!last.ok) {
    if (last.never) return toHuman(WAIT.leftovers)
    await forgeTrouble(db, run, now, last.message, giveUp)
    return null
  }
  const brought = await linked.forge.mergeBranch(linked.repo, {
    into: run.branch!,
    from: run.baseBranch,
  })
  if (!brought.ok && brought.code !== "CONFLICT") {
    await forgeTrouble(db, run, now, brought.message, giveUp)
    return null
  }
  // Where Kaido merges into that same branch, its session solves the conflict
  // before anything is judged (`watchChecks`).
  const target = mergesInto(run)
  if (!brought.ok && target && target !== run.baseBranch) {
    return toHuman(WAIT.clash)
  }
  return move(
    db,
    run,
    {
      buildsOnId: null,
      buildsOnSha: null,
      headSha: (brought.ok && brought.sha) || last.sha || run.headSha,
      error: null,
    },
    now,
    WAIT.brought,
    brought.ok ? WAIT.broughtDetail(run.baseBranch) : WAIT.clash,
  )
}

/**
 * Merges in the last commit of the pull request the run's work contains: what
 * that one took back since goes here too. `never`: it cannot be done, for
 * example because its history was rewritten.
 */
async function bringLast(
  db: Db,
  run: FixRun,
  { forge, repo }: Forge,
): Promise<
  | { ok: true; sha: string | null }
  | { ok: false; never: boolean; message: string }
> {
  const failed = ({ code, message }: { code: string; message: string }) => ({
    ok: false as const,
    never: ["CONFLICT", "NOT_FOUND", "INVALID", "TOO_LARGE"].includes(code),
    message,
  })
  const first = await db.fixRun.findUnique({ where: { id: run.buildsOnId! } })
  if (!first?.prNumber) return failed({ code: "NOT_FOUND", message: "" })
  const found = await forge.getPullRequest(repo, first.prNumber)
  if (!found.ok) return failed(found)
  // Its branch may be gone, or have moved on after the merge.
  const { headSha } = found.pullRequest
  if (headSha !== run.buildsOnSha) {
    const since = await forge.compare(repo, headSha, run.buildsOnSha!)
    if (!since.ok) return failed(since)
    // Not in its history: a merge would keep what it dropped.
    if (since.files.length > 0) return failed({ code: "CONFLICT", message: "" })
  }
  const merged = await forge.mergeBranch(repo, {
    into: run.branch!,
    from: headSha,
  })
  return merged.ok ? { ok: true, sha: merged.sha } : failed(merged)
}

async function deliver(db: Db, run: FixRun, now: Date): Promise<void> {
  // Its last event is what brought it here.
  const { event } = timelineOf(run).at(-1)!
  // Nothing is opened for an issue that was closed meanwhile.
  if (run.prNumber === null && (await issueClosed(db, run))) {
    return cancel(db, run, now, RESUME.closed)
  }
  const giveUp = stuck(run, event, now, FORGE_TIMEOUT_MS)
  const linked = await forgeFor(db, run.repoId)
  if (!linked.ok) return forgeTrouble(db, run, now, linked.message, giveUp)
  const branch = run.branch!
  if (run.prNumber) {
    // Closed while the session worked on it: no other one is opened.
    const own = await ownPull(run, linked)
    if (!own.ok) return forgeTrouble(db, run, now, own.message, giveUp)
    if (own.pr.state === "closed" && !own.pr.merged) {
      return cancel(db, run, now, CLOSED_UNMERGED)
    }
  }
  let others = false
  let unsigned = false
  if (mergesInto(run)) {
    const head = await linked.forge.getBranch(linked.repo, branch)
    if (!head.ok) return forgeTrouble(db, run, now, head.message, giveUp)
    const sha = head.branch?.sha
    if (!sha) return forgeTrouble(db, run, now, "The branch is gone.", giveUp)
    const pushed = await known(db, run, linked, sha)
    if (!pushed.ok) return forgeTrouble(db, run, now, pushed.message, giveUp)
    others = !pushed.ours
    unsigned = others && timelineOf(run).at(-1)?.unsignedSha === sha
    if (
      unsigned &&
      run.sessionId &&
      !eventAt(run, CHECKS.unsigned) &&
      !(await lostTrust(db, run)) &&
      !(await issueClosed(db, run))
    ) {
      await resumeRun(db, run, CHECKS.unsigned, now, {}, undefined, {
        unsignedSha: sha,
      })
      return
    }
    // What the other fix brings in goes on top, and becomes `headSha`.
    if (others && run.buildsOnSha) {
      const left = await leaveMerge(db, run, now)
      if (!left) return
      run = left
    }
  }
  if (run.buildsOnSha) {
    const next = await afterFirst(db, run, now, linked, giveUp)
    if (!next) return
    run = next
  }
  const checked = await guardMerge(db, run, linked, branch)
  if (!checked.ok) return forgeTrouble(db, run, now, checked.message, giveUp)
  if (checked.violation) {
    const result = await forHuman(
      db,
      run,
      now,
      linked,
      checked.violation,
      [],
      null,
      checked,
    )
    if (!result.ok) await forgeTrouble(db, run, now, result.message, giveUp)
    return
  }

  const lost = run.strategy === "branch_only" ? null : await lostTrust(db, run)
  const stop =
    lost !== null
      ? trustNotes[lost]
      : mergesInto(run) && (await issueClosed(db, run))
        ? CHECKS.issueClosed
        : others && mergesInto(run)
          ? unsigned
            ? CHECKS.stillUnsigned
            : CHECKS.byOthers
          : null
  if (stop) {
    const result = await forHuman(db, run, now, linked, stop)
    if (!result.ok) await forgeTrouble(db, run, now, result.message, giveUp)
    return
  }

  if (run.strategy === "branch_only") {
    const done = await move(
      db,
      run,
      { state: "branch_only", outcome: "Branch pushed", error: null },
      now,
      "Done",
      "No pull request: it is yours to open",
    )
    if (done) await settle(db, done)
    return
  }

  const toTarget = mergesInto(run)
  const base = toTarget ?? tookOver(run) ?? run.baseBranch
  const opened = await pullRequestInto(db, run, linked, branch, base)
  if (!opened.ok) return forgeTrouble(db, run, now, opened.message, giveUp)
  const { pr } = opened
  if (pr.merged) return merged(db, run, now, pr, `Merged into ${base}`)

  const next = await move(
    db,
    run,
    {
      state: toTarget ? "waiting_ci" : "pr_open",
      prNumber: pr.number,
      prUrl: pr.url,
      ciState: toTarget ? CI.pending : null,
      outcome: null,
      error: null,
    },
    now,
    run.prNumber ? RESUME.rechecked : "Pull request opened",
    `#${pr.number} into ${base}`,
  )
  if (!next) return endedMeanwhile(db, run, linked, opened)
  // The session is kept: failed checks or a comment can send it on. But nothing
  // more is asked of it while the checks judge what is there.
  if (toTarget) return
  if ((await unsentComments(db, next)).length > 0) {
    await resumeRun(db, next, RESUME.waited, now)
  }
}

/** For the timeline: which failed, and where. */
const saidBriefly = (checks: FailedCheck[]) =>
  checks
    .map(({ name, step, url }) => [name, step, url].filter(Boolean).join(" · "))
    .join(", ")

type Verdict =
  | { state: "pending" }
  | { state: "passed" }
  | { state: "failed"; failing: ForgeCheckRun[] }

/** The required checks, or every check when none are named. */
export function judgeChecks(
  runs: ForgeCheckRun[],
  required: string[],
  ageMs: number,
): Verdict {
  const counted =
    required.length > 0
      ? runs.filter((check) => required.includes(check.name))
      : runs
  const failing = counted.filter((check) => check.state === "failed")
  if (failing.length > 0) return { state: "failed", failing }
  const present =
    required.length > 0
      ? required.every((name) => counted.some((check) => check.name === name))
      : counted.length > 0 && ageMs >= CI_SETTLE_MS
  return present && counted.every((check) => check.state === "passed")
    ? { state: "passed" }
    : { state: "pending" }
}

/** The timeline event that says which commit the checks are read on. */
const WATCHING = "Waiting for checks"

async function watchChecks(db: Db, current: FixRun, now: Date): Promise<void> {
  let run = current
  const began =
    eventAt(run, RESUME.rechecked) ?? eventAt(run, "Pull request opened") ?? now
  // Queued at the last look: the time starts when that is over, or when the
  // forge no longer says so.
  const queued = waitsForMachine(run)
  const entry = run.prNumber
    ? await entryOf(db, run.repoId, run.prNumber)
    : null
  // It may have waited for a batch for hours.
  const readyAt = entry?.headSha === run.headSha ? entry!.okAt : null
  const since = queued
    ? now
    : latest(
        began,
        eventAt(run, MACHINE.over),
        eventAt(run, NO_ANSWER),
        eventAt(run, MACHINE.updated),
        eventAt(run, MACHINE.restarted),
        readyAt,
      )
  const repo = await db.repo.findUniqueOrThrow({ where: { id: run.repoId } })
  const limitMs = repo.checkMinutes * MINUTE
  // Until the checks are read: from then on, since one last moved on.
  let age = now.getTime() - since.getTime()
  let giveUp = age > limitMs + FORGE_TIMEOUT_MS
  // The last look went well, however long they run by now: the forge gets its
  // own time to answer again.
  const wentWell = queued || (run.error === null && age > limitMs)
  const trouble = async (message: string) => {
    if (!wentWell) return forgeTrouble(db, run, now, message, giveUp)
    const change = { ciState: CI.pending, error: message }
    await move(db, run, change, now, NO_ANSWER, message)
  }
  const linked = await forgeFor(db, run.repoId)
  if (!linked.ok) return trouble(linked.message)
  const branch = run.branch!
  const toHuman = async (
    reason: string,
    ciState: string | null,
    failing?: ForgeCheckRun[],
    protectedChange?: ProtectedChange,
  ) => {
    const noted = await move(db, run, { ciState }, now)
    if (!noted) return
    const result = await forHuman(
      db,
      noted,
      now,
      linked,
      reason,
      failing,
      ciState,
      protectedChange,
    )
    if (!result.ok) await forgeTrouble(db, noted, now, result.message, giveUp)
  }
  /** To the session that wrote it, or to a person. */
  const sendBack = async (
    checks: FailedCheck[],
    sha: string,
    failing: ForgeCheckRun[] | null,
    inBatch = false,
  ) => {
    const facts = failed(checks)
    const ciState = failing ? CI.failed : CI.conflicts
    const forPerson = inBatch ? CI.failedInBatch : ciState
    const because = (why: string) =>
      inBatch ? `${why} ${BATCH.failedThere(checks)}` : why
    // Closed or without its trust, a person decides before more is done.
    const lost = await lostTrust(db, run)
    const stop = (await issueClosed(db, run))
      ? CHECKS.issueClosed
      : lost && trustNotes[lost]
    if (stop) return toHuman(because(stop), forPerson, failing ?? undefined)
    const refused = mayNotReturn(run, {
      key: facts.failed.key,
      clash: !failing,
    })
    if (refused) {
      return failing
        ? toHuman(because(CHECKS.outcome[refused]), forPerson, failing)
        : toHuman(CHECKS.clash(run.targetBranch!), ciState)
    }
    await resumeRun(
      db,
      run,
      failing ? CHECKS.sentBack : CHECKS.clashed,
      now,
      { headSha: sha, ciState },
      saidBriefly(
        failing ? checks : checks.map((check) => ({ ...check, step: null })),
      ),
      facts,
    )
  }

  const own = await ownPull(run, linked)
  if (!own.ok) return trouble(own.message)
  if (own.pr.merged) {
    return merged(db, run, now, own.pr, `Merged into ${run.targetBranch}`)
  }
  if (own.pr.state === "closed") {
    return cancel(db, run, now, CLOSED_UNMERGED)
  }

  // Checked, compared and merged: one and the same commit.
  const head = await linked.forge.getBranch(linked.repo, branch)
  if (!head.ok) return trouble(head.message)
  const sha = head.branch?.sha
  if (!sha) return trouble("The branch is gone.")
  // With conflicts it cannot merge, and often no check runs at all. Null: the
  // forge has not worked it out yet.
  const clashes = async () =>
    sendBack(await whatFails(linked, [], run.targetBranch!), sha, null)
  // Whoever pushed it, it is judged only where it is Kaido's to merge.
  const pushed = await known(db, run, linked, sha)
  if (!pushed.ok) return trouble(pushed.message)
  if (!pushed.ours) return toHuman(CHECKS.byOthers, null)
  // With no required checks named, the wait for them to appear counts from
  // when this commit was first seen. All of it has a limit from the pull
  // request, or the session's last turn on it, that pushing cannot stretch.
  if (timelineOf(run).findLast((e) => e.event === WATCHING)?.detail !== sha) {
    const noted = await move(db, run, { headSha: sha }, now, WATCHING, sha)
    if (!noted) return
    run = noted
  }
  const waited = now.getTime() - eventAt(run, WATCHING)!.getTime()
  const batch = verdictOn(entry, sha)
  if (batch.stop) {
    return toHuman(batch.stop, batch.unfinished ? CI.failedInBatch : null)
  }
  if (batch.failed.length > 0) {
    const why = await readFailures(linked.forge, linked.repo, batch.failed)
    return sendBack(why, sha, batch.failed, true)
  }
  if (own.mergeable === false) {
    // Right after a repair the forge can still tell of the conflict before it.
    const old = tookOver(run) !== null && waited < CI_SETTLE_MS
    return old ? undefined : clashes()
  }
  const checks = await linked.forge.getChecks(linked.repo, sha)
  if (!checks.ok && wentWell) return trouble(checks.message)
  const { requiredChecks } = repo
  const runs = checks.ok ? ownRuns(repo, checks.runs) : []
  const verdict: Verdict = checks.ok
    ? judgeChecks(runs, requiredChecks, waited)
    : { state: "pending" }
  const time = checkTime(runs, { since, now, limitMs })
  age = now.getTime() - time.movedAt.getTime()
  giveUp = age > limitMs + FORGE_TIMEOUT_MS

  if (
    verdict.state === "pending" &&
    checks.ok &&
    allQueued(runs, requiredChecks)
  ) {
    if (now.getTime() - began.getTime() >= MAX_QUEUE_MS) {
      return toHuman(CHECKS.noMachine, CI.timedOut)
    }
    await move(
      db,
      run,
      { ciState: CI.queued, error: null },
      now,
      queued ? undefined : MACHINE.waits,
    )
    return
  }
  if (queued) {
    const goesOn = await move(
      db,
      run,
      { ciState: CI.pending },
      now,
      MACHINE.over,
    )
    if (!goesOn) return
    run = goesOn
  }
  if (verdict.state === "failed") {
    const why = await readFailures(linked.forge, linked.repo, verdict.failing)
    return sendBack(why, sha, verdict.failing)
  }
  if (
    verdict.state === "pending" &&
    waited >= CI_SETTLE_MS &&
    onlyStopped(runs, requiredChecks)
  ) {
    // Cancelled, which is nobody's failure: a commit without changes starts
    // them again. The App may not run a job again by itself.
    if (restartsOf(run, MACHINE.restarted, began) >= RESTARTS_MAX) {
      return toHuman(CHECKS.keepsCancelled, CI.timedOut)
    }
    const claimed = await move(db, run, {}, now)
    if (!claimed) return
    run = claimed
    const pushedAgain = await linked.forge.pushEmpty(
      linked.repo,
      branch,
      sha,
      PULL_RUN.restartMessage,
    )
    if (!pushedAgain.ok) {
      return pushedAgain.code === "UNAVAILABLE" ||
        pushedAgain.code === "RATE_LIMITED"
        ? trouble(pushedAgain.message)
        : toHuman(CHECKS.keepsCancelled, CI.timedOut)
    }
    await move(
      db,
      run,
      { headSha: pushedAgain.sha, ciState: CI.pending, error: null },
      now,
      MACHINE.restarted,
      runs
        .filter((check) => check.stopped)
        .map((check) => check.name)
        .join(", "),
    )
    return
  }
  if (verdict.state === "pending") {
    if (
      checks.ok &&
      runs.length === 0 &&
      requiredChecks.length === 0 &&
      waited >= NO_CHECKS_MS
    ) {
      return toHuman(CHECKS.noChecks, CI.none)
    }
    // One that does not show can need a job that is still queued.
    const toCome =
      lacks(runs, requiredChecks) && runs.some((check) => check.queued)
    const late =
      (age > limitMs && !toCome) ||
      time.late.some(
        ({ name }) =>
          requiredChecks.length === 0 || requiredChecks.includes(name),
      ) ||
      now.getTime() - latest(began, readyAt).getTime() >= MAX_QUEUE_MS
    // A first look that comes late still gives the checks their short wait.
    if (late && (waited >= CI_SETTLE_MS || giveUp)) {
      return toHuman(CHECKS.timedOut, CI.timedOut)
    }
    await move(
      db,
      run,
      { ciState: CI.pending, error: checks.ok ? null : checks.message },
      now,
    )
    return
  }

  // The branch may have moved since it was last compared.
  const checked = await guardMerge(db, run, linked, sha)
  if (!checked.ok) return forgeTrouble(db, run, now, checked.message, giveUp)
  if (checked.violation) {
    return toHuman(checked.violation, CI.passed, undefined, checked)
  }
  // Green, but a step outside the code comes first.
  const held = await readHold(db, linked, {
    repoId: run.repoId,
    number: run.prNumber!,
    head: sha,
  })
  if (!held.ok) return forgeTrouble(db, run, now, held.message, giveUp)
  if (held.why) return toHuman(held.why, CI.passed)
  const workflows = checked.workflows && held.ciFiles.some(isWorkflowFile)
  // The last look: removed, edited or replied to since it was queued, it waits.
  const lost = await lostTrust(db, run)
  if (lost) return toHuman(trustNotes[lost], CI.passed)
  if (repo.batching) {
    if (await issueClosed(db, run)) {
      return toHuman(CHECKS.issueClosed, CI.passed)
    }
    const first = run.ciState !== CI.batch
    const waits = await move(
      db,
      run,
      { ciState: CI.batch, error: null },
      now,
      first ? BATCH.joined : undefined,
    )
    if (!waits) return
    const joined = await joinLine(
      db,
      linked,
      {
        repo,
        prNumber: run.prNumber!,
        base: run.targetBranch!,
        headSha: sha,
        workflows,
        fixRunId: run.id,
      },
      now,
    )
    if (!joined.ok) await waitWith(db, waits, now, joined.message)
    return
  }
  // One merge into a branch at a time, so that what a late one was tested on is
  // still the newest. With the issue's lock: it cannot be closed between the
  // look and the merge.
  const target = run.targetBranch!
  const result = await withIssueLock(`merge:${run.repoId}:${target}`, () =>
    withIssueLock(run.issueId, async () => {
      if (await issueClosed(db, run)) return null
      if (isLate(run)) {
        const newer = await linked.forge.commitsSince(linked.repo, sha, target)
        if (!newer.ok && newer.code !== "TOO_LARGE") {
          return { silent: newer.message }
        }
        if (!newer.ok || newer.commits.length > 0) return "behind" as const
      }
      return linked.forge.mergePullRequest(
        linked.repo,
        run.prNumber!,
        sha,
        ...(workflows ? [{ squashFirst: false, workflows }] : []),
      )
    }),
  )
  if (!result) return toHuman(CHECKS.issueClosed, CI.passed)
  if (result === "behind") {
    const updates = timelineOf(run).filter((e) => e.event === MACHINE.updated)
    if (updates.length >= UPDATES_MAX) {
      return toHuman(CHECKS.keepsMoving(target), CI.passed)
    }
    const brought = await linked.forge.mergeBranch(
      linked.repo,
      { into: branch, from: target },
      // For what the target branch has already: its own change has none.
      { workflows: true },
    )
    if (!brought.ok && brought.code === "NO_WORKFLOWS") {
      // Others wait for their turn behind it, so a person is asked once.
      await move(
        db,
        run,
        { ciState: CI.permission, error: null },
        now,
        waitsForPermission(run) ? undefined : MACHINE.permission,
      )
      return
    }
    if (!brought.ok && brought.code === "CONFLICT") return clashes()
    if (!brought.ok) {
      return brought.code === "UNAVAILABLE" || brought.code === "RATE_LIMITED"
        ? forgeTrouble(db, run, now, brought.message, giveUp)
        : toHuman(CHECKS.notUpdated(target), CI.passed)
    }
    const updated = await move(
      db,
      run,
      { headSha: brought.sha ?? sha, ciState: CI.pending, error: null },
      now,
      MACHINE.updated,
      target,
    )
    if (updated) await closeOther(run, linked)
    return
  }
  if ("silent" in result) {
    return forgeTrouble(db, run, now, result.silent, giveUp)
  }
  if (!result.ok) {
    if (result.code === "UNAVAILABLE" && age <= limitMs) {
      return waitWith(db, run, now, result.message)
    }
    // Something else may have been merged since it was looked at.
    const after = await ownPull(run, linked)
    if (after.ok && after.mergeable === false) return clashes()
    if (after.ok && after.mergeable === null && age <= limitMs) {
      return waitWith(db, run, now, result.message)
    }
    if (result.code === "NO_WORKFLOWS") {
      return toHuman(WORKFLOW_JUDGE.notPermitted, CI.passed)
    }
    return toHuman(CHECKS.refused, CI.passed)
  }
  await merged(db, run, now, own.pr, `Merged into ${run.targetBranch}`)
}

/**
 * A person got a pull request into the base branch. Where Kaido merges into
 * another one, the branch now holds what is on that: it only goes there.
 */
async function closeOther(run: FixRun, { forge, repo }: Forge) {
  if (run.baseBranch === run.targetBranch) return
  const found = await forge.findPullRequest(repo, run.branch!, run.baseBranch)
  const other = found.ok ? found.pullRequest : null
  if (other?.state === "open" && other.number !== run.prNumber) {
    await forge.closePullRequest(repo, other.number)
  }
}

/** Its batch was merged (lib/core/batches). */
export async function landedFix(db: Db, run: FixRun, said: string, now: Date) {
  const done = await move(
    db,
    run,
    {
      state: "merged",
      ciState: CI.passed,
      outcome: `Merged into ${run.targetBranch}`,
      error: null,
    },
    now,
    "Merged",
    said,
  )
  if (done) await settle(db, done)
}

/** Its own checks. A slow one that was skipped is one that is still to run. */
const ownRuns = (repo: Batching, all: ForgeCheckRun[]): ForgeCheckRun[] => {
  const { runs, skipped } = ownChecks(repo, all)
  return [
    ...runs,
    ...skipped.map((name) => ({ name, state: "pending" as const, url: null })),
  ]
}

/** Whether a later run of its issue took its place. */
const isReplaced = async (db: Db, run: FixRun) =>
  (await db.fixRun.count({
    where: {
      issueId: run.issueId,
      repoId: run.repoId,
      reproduceOnly: false,
      number: { gt: run.number },
    },
  })) > 0

/**
 * What a run is to do that a person got only because its checks were not done
 * in time. `go`: they are in. `turn`: too, but another late one is under way
 * into its branch. `stays`: with the person. Null: the forge does not say.
 */
async function lateStanding(
  db: Db,
  run: FixRun,
  now: Date,
): Promise<"go" | "turn" | "stays" | null> {
  const target = mergesInto(run)
  if (
    run.state !== "pr_for_human" ||
    (run.ciState !== CI.timedOut && run.ciState !== CI.turn) ||
    !target ||
    !run.branch ||
    !run.headSha ||
    !run.prNumber ||
    (await issueClosed(db, run))
  ) {
    return "stays"
  }
  const stored = await db.repo.findUniqueOrThrow({ where: { id: run.repoId } })
  if (!stored.fixingEnabled) return "stays"
  if (await isReplaced(db, run)) return "stays"
  const linked = await forgeFor(db, run.repoId)
  if (!linked.ok) return null
  const { forge, repo } = linked
  const head = await forge.getBranch(repo, run.branch)
  if (!head.ok) return null
  if (head.branch?.sha !== run.headSha) return "stays"
  const checks = await forge.getChecks(repo, run.headSha)
  if (!checks.ok) return null
  const verdict = judgeChecks(
    ownRuns(stored, checks.runs),
    stored.requiredChecks,
    CI_SETTLE_MS,
  )
  if (verdict.state === "pending") return "stays"
  // The person has one into the base branch, which can be another one.
  const pull = await forge.findPullRequest(repo, run.branch, target)
  if (!pull.ok) return null
  if (pull.pullRequest?.state !== "open") return "stays"
  const taken = await db.pullRun.count({
    where: {
      repoId: run.repoId,
      prNumber: { in: [run.prNumber, pull.pullRequest.number] },
      activeKey: { not: null },
    },
  })
  if (taken > 0) return "stays"
  // A step that comes first can be known on that one alone.
  const held = await readHold(db, linked, {
    repoId: run.repoId,
    number: run.prNumber,
    head: run.headSha,
  })
  if (!held.ok) return null
  if (held.why) return "stays"
  return !stored.batching &&
    (await lateUnderWay(db, { repoId: run.repoId, branch: target }, now))
    ? "turn"
    : "go"
}

/**
 * A run a person got only because its checks were not done in time: once they
 * are, it goes on as it was set to, and everything is looked at again on the
 * way (`deliver`). Not where its branch has moved, or somebody else is at it.
 * It does not wait for a free place: in a busy repository there never is one,
 * and it needs no session. One that has to go back to its own queues for that.
 * Without batches one goes on at a time for each target branch (`late.ts`), and
 * the others say that they wait for their turn. False: nothing was written.
 */
export async function lateChecks(
  db: Db,
  run: FixRun,
  now: Date,
): Promise<boolean> {
  const standing = await lateStanding(db, run, now)
  const waits = run.ciState === CI.turn
  if (standing === "turn" && !waits) {
    const change = { ciState: CI.turn, outcome: MACHINE.turn }
    return (await move(db, run, change, now, MACHINE.turn)) !== null
  }
  if (standing === "stays" && waits) {
    const change = { ciState: CI.timedOut, outcome: CHECKS.timedOut }
    return (await move(db, run, change, now)) !== null
  }
  if (standing !== "go") return false
  const goesOn = await move(
    db,
    run,
    {
      state: "branch_pushed",
      ciState: null,
      outcome: null,
      error: null,
      finishedAt: null,
    },
    now,
    MACHINE.again,
  )
  if (!goesOn) return false
  await db.issue.updateMany({
    where: { id: run.issueId, status: "open" },
    data: { status: "fix_running" },
  })
  await wakeRepo(db, run.repoId, `fix run ${run.number} goes on`)
  return true
}

/**
 * A person is to merge it, which says nothing about its checks: when those fail
 * they go back to its session, as often as for any other run, and then the
 * person has it again. They stay the one who merges it. Where it may not go
 * back, `ciState` says so, and what is wrong is theirs too. False: nothing was
 * written.
 */
export async function checksOfWaiting(
  db: Db,
  run: FixRun,
  now: Date,
): Promise<boolean> {
  if (!repairsChecks(run) || !run.branch || !run.prNumber) return false
  const { repoId, prNumber } = run
  const stored = await db.repo.findUniqueOrThrow({ where: { id: repoId } })
  if (
    !stored.fixingEnabled ||
    (await isHeld(db, run.issueId)) ||
    (await pullIsHeld(db, { repoId, prNumber })) ||
    (await db.pullRun.count({
      where: { repoId, prNumber, activeKey: { not: null } },
    })) > 0
  ) {
    return false
  }
  const linked = await forgeFor(db, repoId)
  if (!linked.ok) return false
  const { forge, repo } = linked
  const head = await forge.getBranch(repo, run.branch)
  if (!head.ok || head.branch?.sha !== run.headSha) return false
  const checks = await forge.getChecks(repo, run.headSha!)
  if (!checks.ok) return false
  // Where a person merges, all of them count.
  const verdict = judgeChecks(ownRuns(stored, checks.runs), [], CI_SETTLE_MS)
  if (verdict.state !== "failed") return false

  const { failing } = verdict
  const why = await readFailures(forge, repo, failing)
  const facts = failed(why)
  const lost = await lostTrust(db, run)
  // The fixer on pull requests had this commit already, and pushed nothing.
  const tried = await db.pullRun.count({
    where: { repoId, prNumber, headSha: run.headSha!, worked: true },
  })
  const refused = tried > 0 ? "nothing" : mayNotReturn(run, facts.failed)
  const stop = (await issueClosed(db, run))
    ? CHECKS.issueClosed
    : lost
      ? trustNotes[lost]
      : (await isReplaced(db, run))
        ? CHECKS.outcome.nothing
        : refused && CHECKS.outcome[refused]
  if (stop && run.state === "pr_open") {
    // Until now nothing but the merge was theirs.
    return (await forHuman(db, run, now, linked, stop, failing, CI.failed)).ok
  }
  if (stop) {
    const outcome = [
      run.outcome === stop ? null : run.outcome?.replace(/\.$/, ""),
      stop,
    ]
      .filter(Boolean)
      .join(". ")
    const left = await move(
      db,
      run,
      { ciState: CI.failed, strategy: "pr", deliveryByRules: false, outcome },
      now,
      FOR_PERSON,
      [stop, failing[0]?.url].filter(Boolean).join(" "),
    )
    return left !== null
  }
  const goesOn = await resumeRun(
    db,
    run,
    CHECKS.sentBack,
    now,
    { ciState: CI.failed },
    saidBriefly(why),
    { ...facts, forPerson: true },
  )
  return goesOn !== null
}

const isConfidential = async (db: Db, run: FixRun) =>
  (await db.issue.count({
    where: { id: run.issueId, confidential: true },
  })) > 0

/** Moves one run one step. */
export async function advance(
  db: Db,
  run: FixRun,
  now: Date,
  /** Where a new session of it goes. Left out: it is chosen here. */
  choice?: Choice,
): Promise<void> {
  if (await isHeld(db, run.issueId)) return
  if (run.step === "reproduce" && (await isConfidential(db, run))) {
    return endReproducing(db, run, now)
  }
  switch (run.state) {
    case "queued":
      return run.sessionId ? resume(db, run, now) : start(db, run, now, choice)
    case "starting":
      // With a session: interrupted while that one was sent on.
      return run.sessionId
        ? notResumed(db, run, now, RESUME.silent)
        : start(db, run, now, choice)
    case "session_running":
    case "blocked":
      return watchSession(db, run, now)
    case "branch_pushed":
      return deliver(db, run, now)
    case "waiting_ci":
      return watchChecks(db, run, now)
    case "waiting_outside":
      return watchOutside(db, run, now)
    default:
      return
  }
}
