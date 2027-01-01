import type { FixerPoll } from "@/lib/core/contracts/fixer"
import {
  chooseFixer,
  environmentAt,
  type Choice,
  type Seat,
} from "@/lib/core/fix/choose"
import { oneLine } from "@/lib/core/fix/cut"
import { fixerById, fixerIdOf, fixerOf } from "@/lib/core/fix/fixer"
import { endSession } from "@/lib/core/fix/left-session"
import {
  endedOnLimit,
  limitInError,
  recordedLimit,
  saysLimit,
  type Limit,
} from "@/lib/core/fix/limit"
import {
  didNotStart,
  givenUpOn,
  MAX_ATTEMPTS,
  modelOf,
  outOfTries,
} from "@/lib/core/fix/ran-on"
import { scrub } from "@/lib/core/fix/scrub"
import {
  confirmLimit,
  noteLimit,
  noteRefusal,
  PROOF_MS,
  sessionWorks,
  type MetLimit,
} from "@/lib/core/fix/usage"
import { knownRepos, lookUp } from "@/lib/core/repos/reads"
import type { Db } from "@/lib/db"
import {
  Prisma,
  type TriageSession,
  type Verdict,
} from "@/lib/generated/prisma/client"
import { FIXERS } from "@/lib/strings/fixers"
import { BY_SESSION } from "@/lib/strings/review"

import type { Answer } from "./answer"
import { newDocsCall } from "./docs"
import { lookAt, passToModel, readVerdict, settleVerdict } from "./run"
import { REVIEWABLE } from "./select"
import { endTriage } from "./session-queue"
import { askAgain, saidVerdict, triageTask } from "./session-task"
import { sessionMayRead } from "./who-reads"

/**
 * One issue judged by a session. The fixer's runner gives it a place and a
 * provider, as it does for a fix, and calls `triageStep` once a minute. The
 * verdict is the model's by any measure: the same brief, the same checks, the
 * same rules and approvals. A session keeps nothing for later: one that is cut
 * off is left, and a new one starts.
 */

const MINUTE = 60_000
/** It reads one page and writes one message. */
export const TRIAGE_TIMEOUT_MS = 30 * MINUTE
/** A session that was asked again has said nothing for so long. */
const SILENT_MS = 10 * MINUTE
/** An issue that changes all the time comes to an end too. */
const RESTARTS_MAX = 3

/** Whether what a session is told has something private in it. */
export async function triageIsPrivate(
  db: Db,
  { orgId, issueId }: Pick<TriageSession, "orgId" | "issueId">,
): Promise<boolean> {
  const { confidential } = await db.issue.findUniqueOrThrow({
    where: { id: issueId },
    select: { confidential: true },
  })
  if (confidential) return true
  // It is told of other issues and other repositories too, so with one of them
  // private any task may be.
  const names = (await knownRepos(db, orgId)).map((repo) => repo.fullName)
  const looked = await lookUp(db, orgId, names)
  return (
    !looked.ok ||
    names.some((name) => looked.seen.get(name.toLowerCase())?.private !== false)
  )
}

type Change = Prisma.TriageSessionUncheckedUpdateManyInput

/** Null: somebody else moved it first. */
async function write(
  db: Db,
  { id, state, sessionId }: TriageSession,
  data: Change,
): Promise<TriageSession | null> {
  const { count } = await db.triageSession.updateMany({
    where: { id, state, sessionId },
    data,
  })
  return count > 0
    ? db.triageSession.findUniqueOrThrow({ where: { id } })
    : null
}

const NO_SESSION = {
  sessionId: null,
  sessionUrl: null,
  seenAt: null,
  askedAgain: false,
  bare: Prisma.DbNull,
  heardAt: null,
  docsHash: null,
  startedAt: null,
} satisfies Change

type End = Parameters<typeof endTriage>[2]

async function end(db: Db, row: TriageSession, how: End, now: Date) {
  await endTriage(db, row, how, now)
  await endSession(db, row, now)
}

const kindOf = ({ kind, closeReason }: Verdict) =>
  kind === "close" ? `close:${closeReason}` : kind

const failed = async (db: Db, row: TriageSession, why: string, now: Date) => {
  const { number } = await db.issue.findUniqueOrThrow({
    where: { id: row.issueId },
    select: { number: true },
  })
  const error = `#${number}: ${oneLine(scrub(why), 300)}`
  await end(db, row, { state: "failed", error }, now)
}

/**
 * Ends it where nobody waits for its verdict any more: that is in, or a person
 * was faster. True: it is over.
 */
async function isOver(db: Db, row: TriageSession, now: Date): Promise<boolean> {
  // Also where Kaido stopped between the verdict and this.
  const verdict = await db.verdict.findFirst({
    where: { reviewRunId: row.reviewRunId, issueId: row.issueId },
  })
  if (verdict) {
    await end(db, row, { state: "done", kind: kindOf(verdict) }, now)
    return true
  }
  const { org, app, ...issue } = await db.issue.findUniqueOrThrow({
    where: { id: row.issueId },
    include: { org: true, app: true },
  })
  const wanted =
    REVIEWABLE.includes(issue.status) &&
    !issue.appUndecided &&
    !issue.fixerSince &&
    !issue.heldAt &&
    !app.archivedAt &&
    // What is under way is finished.
    (org.triageBy === "sessions" || row.state === "running")
  if (!wanted) await end(db, row, { state: "cancelled" }, now)
  return !wanted
}

/** Back in line, without its session. */
async function again(db: Db, row: TriageSession, change: Change, now: Date) {
  const queued = await write(db, row, {
    ...NO_SESSION,
    state: "queued",
    blockedOn: null,
    ...change,
  })
  if (queued) await endSession(db, row, now)
}

/** The session came to nothing by itself. */
async function lost(db: Db, row: TriageSession, why: string, now: Date) {
  if (row.attempts >= MAX_ATTEMPTS) return failed(db, row, why, now)
  await again(db, row, { error: oneLine(scrub(why)) }, now)
}

/** Out of usage: no try of its own. Whoever has usage first takes it. */
async function limitedBy(
  db: Db,
  row: TriageSession,
  limit: MetLimit,
  now: Date,
) {
  await noteLimit(db, fixerIdOf(row), limit, row.startedAt, now)
  await again(
    db,
    row,
    { limitedAt: now, attempts: Math.max(0, row.attempts - 1), error: null },
    now,
  )
}

export async function triageStep(
  db: Db,
  row: TriageSession,
  now: Date,
  choice?: Choice,
): Promise<void> {
  if (await isOver(db, row, now)) return
  if (row.state === "running") return watch(db, row, now)
  return start(db, row, now, choice)
}

async function start(
  db: Db,
  row: TriageSession,
  now: Date,
  given?: Choice,
): Promise<void> {
  const choice = given ?? (await chooseFixer(db, { triage: row }, now))
  if (!choice.seat) {
    if (!("reason" in choice)) return
    if (givenUpOn(row).length > 0 && (choice.spent || !choice.every)) {
      return failed(db, row, row.error ?? choice.reason, now)
    }
    await write(db, row, { blockedOn: choice.reason })
    return
  }
  const { seat } = choice
  if (outOfTries(row)) {
    return failed(db, row, row.error ?? BY_SESSION.noStart, now)
  }
  const fixer = await fixerById(db, seat.id)
  const status = await fixer.status()
  if (!status.ok || !status.signedIn) {
    await write(db, row, {
      blockedOn: status.ok ? FIXERS.signedOut : status.message,
    })
    return
  }
  const looked = await lookAt(db, row.issueId, now, { forSession: true })
  if (!looked) return end(db, row, { state: "cancelled" }, now)
  // Somebody else may have joined in while it was in line.
  if (!(await sessionMayRead(db, row.issueId))) {
    const { trigger } = await db.reviewRun.findUniqueOrThrow({
      where: { id: row.reviewRunId },
    })
    await end(db, row, { state: "cancelled" }, now)
    await passToModel(db, looked.issue, trigger)
    return
  }
  const repo = await db.repo.findUniqueOrThrow({ where: { id: row.repoId } })
  const docs = newDocsCall()
  const task = triageTask(looked, status.taskChars ?? Infinity, docs)
  // Stored before the call: a crash during it still counts as a try.
  const starting = await write(db, row, {
    ...NO_SESSION,
    state: "starting",
    attempts: row.attempts + 1,
    seenAt: looked.issue.updatedAt,
    shown: looked.shown,
    docsHash: docs?.hash ?? null,
    fixerId: seat.id,
    fixerName: seat.name,
    fixerModel: null,
    fixerWhy: seat.why,
    blockedOn: null,
    error: null,
  })
  if (!starting) return
  // Another provider may take more.
  if (task === null)
    return passOn(db, starting, row, seat, BY_SESSION.tooLong, now)

  const session = await fixer.start({
    repo: repo.fullName,
    baseBranch: repo.baseBranch,
    task,
    title: BY_SESSION.title(looked.issue.number),
    environmentId: environmentAt(repo, seat.id),
  })
  if (!session.ok) {
    const limit = limitInError(session.message, now)
    if (limit) {
      await noteRefusal(db, seat.id, limit, now)
      await write(db, starting, { state: "queued", attempts: row.attempts })
      return
    }
    // One may be at work all the same.
    if (session.code === "CONFLICT") {
      return failed(db, starting, session.message, now)
    }
    return passOn(db, starting, row, seat, session.message, now)
  }
  const running = await write(db, starting, {
    state: "running",
    sessionId: session.externalId,
    sessionUrl: session.url,
    fixerModel: modelOf(session.model),
    failedFixers: [],
    limitedAt: null,
    startedAt: now,
  })
  // It was ended while the session started.
  if (!running) {
    await endSession(db, { ...starting, sessionId: session.externalId }, now)
  }
}

/** This provider did not start it. */
async function passOn(
  db: Db,
  starting: TriageSession,
  before: TriageSession,
  seat: Seat,
  why: string,
  now: Date,
) {
  const { passed, waits, data } = didNotStart(starting, before, seat)
  if (!passed && !waits && starting.attempts >= MAX_ATTEMPTS) {
    return failed(db, starting, why, now)
  }
  await write(db, starting, {
    ...data,
    state: "queued",
    error: oneLine(scrub(why)),
  })
}

/** Whether its last words came after it was asked again. */
function isFresh(row: TriageSession, { lastMessage }: FixerPoll): boolean {
  if (!row.heardAt) return true
  if (!lastMessage) return false
  const at = Date.parse(lastMessage.at ?? "")
  return Number.isNaN(at)
    ? !saysLimit(lastMessage.text)
    : at > row.heardAt.getTime()
}

async function watch(db: Db, row: TriageSession, now: Date): Promise<void> {
  const provider = fixerIdOf(row)
  const fixer = await fixerOf(db, row)
  const age = now.getTime() - (row.startedAt ?? now).getTime()
  const overdue = age > TRIAGE_TIMEOUT_MS
  const { sessionId } = row
  if (!sessionId) return lost(db, row, BY_SESSION.lost, now)
  const poll = await fixer.poll(sessionId)
  if (!poll.ok) {
    if (overdue) return lost(db, row, poll.message, now)
    await write(db, row, { error: oneLine(poll.message) })
    return
  }
  const fixerModel = modelOf(poll.model)
  if (row.error || (fixerModel && fixerModel !== row.fixerModel)) {
    const noted = await write(db, row, {
      error: null,
      ...(fixerModel ? { fixerModel } : {}),
    })
    if (!noted) return
    row = noted
  }

  const fresh = isFresh(row, poll)
  // Whole, it is the answer, also where the session still counts as at work.
  const said = fresh ? saidVerdict(poll.lastMessage?.text) : null
  if (said) {
    await sessionWorks(db, provider, row.startedAt, now)
    return judge(db, row, said.given, poll, now)
  }

  const ended = poll.state === "turn_ended" || poll.state === "gone"
  const met = (limit: Limit | null) => confirmLimit(db, provider, limit, now)
  const stopped = await met(
    ended && fresh ? endedOnLimit(poll, false, now) : null,
  )
  if (stopped) return limitedBy(db, row, stopped, now)
  const recorded = await met(recordedLimit(poll, now))
  if (recorded && (overdue || ended)) return limitedBy(db, row, recorded, now)
  if (age >= PROOF_MS || (ended && fresh)) {
    if (recorded) await noteLimit(db, provider, recorded, row.startedAt, now)
    else await sessionWorks(db, provider, row.startedAt, now)
  }

  if (overdue) return lost(db, row, BY_SESSION.tooSlow, now)
  if (poll.state === "gone") return lost(db, row, BY_SESSION.lost, now)
  // One its provider cannot tell of still has its time, which is short.
  if (poll.state === "working" || poll.state === "unknown") return
  if (poll.state === "blocked") {
    // It needs nothing that a person would have to allow.
    if (poll.permission) {
      await fixer.decline(sessionId, BY_SESSION.declined, poll.permission.id)
      return
    }
    return fresh ? unusable(db, row, BY_SESSION.asked, poll, now) : undefined
  }
  if (!fresh) {
    // The turn that ended is the one before it was asked again.
    if (now.getTime() - row.heardAt!.getTime() > SILENT_MS) {
      await conclude(db, row, bareOf(row), now)
    }
    return
  }
  return unusable(db, row, BY_SESSION.noVerdict, poll, now)
}

async function judge(
  db: Db,
  row: TriageSession,
  given: unknown,
  poll: FixerPoll,
  now: Date,
): Promise<void> {
  const looked = await lookAt(db, row.issueId, now)
  if (!looked) return end(db, row, { state: "cancelled" }, now)
  const read = await readVerdict(db, looked, given, row.shown)
  if ("answer" in read) return conclude(db, row, { given }, now)
  if (!read.bare) return unusable(db, row, read.problem, poll, now)
  const noted = await write(db, row, {
    bare: given as Prisma.InputJsonValue,
  })
  if (noted) await unusable(db, noted, read.problem, poll, now)
}

const bareOf = ({ bare }: TriageSession) =>
  bare === null ? null : { given: bare as unknown }

/** Asked once more, as the model is. Then what there is has to do. */
async function unusable(
  db: Db,
  row: TriageSession,
  problem: string,
  poll: FixerPoll,
  now: Date,
): Promise<void> {
  if (row.askedAgain || poll.state === "gone") {
    return conclude(db, row, bareOf(row), now)
  }
  const last = new Date(poll.lastMessage?.at ?? NaN)
  // Stored before the call, so that it never gets it twice.
  const asked = await write(db, row, {
    askedAgain: true,
    heardAt: Number.isNaN(+last) ? now : last,
  })
  if (!asked) return
  const fixer = await fixerOf(db, asked)
  const sent = await fixer.send(asked.sessionId!, askAgain(problem))
  if (sent.ok) return
  const limit = limitInError(sent.message, now)
  if (limit) {
    await noteRefusal(db, fixerIdOf(asked), limit, now)
    return again(db, asked, { limitedAt: now, attempts: row.attempts - 1 }, now)
  }
  await conclude(db, asked, bareOf(asked), now)
}

/** Null: it gave no answer that can be used, so a person decides. */
async function conclude(
  db: Db,
  row: TriageSession,
  said: { given: unknown } | null,
  now: Date,
): Promise<void> {
  const looked = await lookAt(db, row.issueId, now)
  if (!looked) return end(db, row, { state: "cancelled" }, now)
  let answer: Answer | null = null
  if (said) {
    const read = await readVerdict(db, looked, said.given, row.shown)
    answer = "answer" in read ? read.answer : (read.bare ?? null)
  }
  const run = await db.reviewRun.findUniqueOrThrow({
    where: { id: row.reviewRunId },
  })
  const result = await settleVerdict(db, looked, run, answer, {
    seenAt: row.seenAt ?? row.createdAt,
    now,
    session: true,
  })
  if (!result.ok) return failed(db, row, result.message, now)
  if ("kind" in result) {
    return end(db, row, { state: "done", kind: result.kind }, now)
  }
  // The issue changed since the session was told of it: another one looks anew.
  if (row.restarts >= RESTARTS_MAX) {
    return failed(db, row, BY_SESSION.keepsChanging, now)
  }
  await again(
    db,
    row,
    { restarts: row.restarts + 1, attempts: 0, error: null },
    now,
  )
}
