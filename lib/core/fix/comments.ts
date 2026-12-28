import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Decider } from "@/lib/core/contracts/seams"
import { withIssueLock } from "@/lib/core/issues/lock"
import { fixRepos } from "@/lib/core/review/execute"
import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"
import { ABANDON, COMMENTS, RESUME } from "@/lib/strings/fix"

import { waitingRun } from "./abandon"
import { getFixer } from "./fixer"
import { limitInError } from "./limit"
import { resumeRun } from "./queue"
import { scrub } from "./scrub"
import { CI, LISTENING } from "./states"
import { eventAt } from "./store"

/**
 * What an admin writes for the fixer. A running session gets it at once; one
 * that waits for an answer, or whose pull request is open, goes on with it;
 * every later run has it in its task. A FixerDelivery row is made before anything is
 * sent, so no session gets a comment twice.
 */

/** With a trusted request of the longest kind, these still fit one task. */
export const COMMENTS_MAX = 5000
/** What each one takes in a task besides its words. */
const HEADING = 20
const sizeOf = (body: string) => scrub(body).length + HEADING
/** The same words twice within this long is a double click. */
const REPEAT_MS = 60 * 1000

export function issueComments(db: Db, issueId: string) {
  return db.activityEntry.findMany({
    where: { issueId, type: "fixer_comment" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, body: true },
  })
}

/** Notes which comments go into a run's task, before the session starts. */
export async function claimForTask(db: Db, runId: string, ids: string[]) {
  await db.fixerDelivery.createMany({
    data: ids.map((commentId) => ({ commentId, fixRunId: runId })),
    skipDuplicates: true,
  })
}

/** The session started with them. */
export async function markSent(
  db: Db,
  runId: string,
  ids: string[],
  now: Date,
) {
  await db.fixerDelivery.updateMany({
    where: { fixRunId: runId, commentId: { in: ids } },
    data: { sentAt: now, failed: false },
  })
}

/**
 * Sends one comment to a run's session, once. Null: it was already tried, or
 * the session is no longer at work.
 */
async function send(
  db: Db,
  run: FixRun,
  comment: { id: string; body: string },
): Promise<boolean | null> {
  // Looked at again for each one: a message wakes a session that was stopped.
  const listening = await db.fixRun.count({
    where: {
      id: run.id,
      sessionId: run.sessionId,
      state: { in: LISTENING },
    },
  })
  if (listening === 0) return null
  const key = { commentId: comment.id, fixRunId: run.id }
  const { count } = await db.fixerDelivery.createMany({
    data: [key],
    skipDuplicates: true,
  })
  if (count === 0) return null
  const sent = await getFixer().send(
    run.sessionId!,
    `${COMMENTS.message}\n\n${scrub(comment.body)}`,
  )
  // Refused, not lost: it goes in with the message that lets the session go on.
  if (!sent.ok && limitInError(sent.message, new Date())) {
    await unclaim(db, run.id, [comment.id])
    return null
  }
  await db.fixerDelivery.update({
    where: { commentId_fixRunId: key },
    // The time it went in, or later: a session's message from before it did
    // not answer it.
    data: sent.ok ? { sentAt: new Date() } : { failed: true },
  })
  return sent.ok
}

/** When the run's session last got a comment, or word of a confidential issue. */
export async function lastSent(db: Db, runId: string): Promise<Date | null> {
  const [{ _max }, run] = await Promise.all([
    db.fixerDelivery.aggregate({
      where: { fixRunId: runId },
      _max: { sentAt: true },
    }),
    db.fixRun.findUnique({
      where: { id: runId },
      select: { toldConfidentialAt: true },
    }),
  ])
  const times = [_max.sentAt, run?.toldConfidentialAt ?? null]
  return times.reduce((a, b) => (a && b ? (a > b ? a : b) : (a ?? b)))
}

/** They were not taken: the run can be tried with them again. */
async function unclaim(db: Db, runId: string, ids: string[]) {
  await db.fixerDelivery.deleteMany({
    where: { fixRunId: runId, commentId: { in: ids }, sentAt: null },
  })
}

/** The comments this run has not had, nor was tried with. */
export function unsentComments(db: Db, run: FixRun) {
  return db.activityEntry.findMany({
    where: {
      issueId: run.issueId,
      type: "fixer_comment",
      deliveries: { none: { fixRunId: run.id } },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, body: true },
  })
}

/** Everything a waiting session has not had yet, as one message. */
export async function sendWaiting(
  db: Db,
  run: FixRun,
  message: (comments: string[]) => string,
): Promise<Result> {
  return withIssueLock(run.issueId, async () => {
    const comments = await unsentComments(db, run)
    const ids = comments.map((comment) => comment.id)
    await claimForTask(db, run.id, ids)
    const sent = await getFixer().send(
      run.sessionId!,
      message(comments.map((comment) => scrub(comment.body))),
    )
    if (sent.ok) await markSent(db, run.id, ids, new Date())
    else if (limitInError(sent.message, new Date())) {
      await unclaim(db, run.id, ids)
    } else await markFailed(db, run.id, ids)
    return sent
  })
}

/** They cannot reach this run: they wait for another one. */
export async function markFailed(db: Db, runId: string, ids: string[]) {
  await claimForTask(db, runId, ids)
  await db.fixerDelivery.updateMany({
    where: { fixRunId: runId, commentId: { in: ids } },
    data: { failed: true },
  })
}

/**
 * A comment is an answer to the run that asked, and something new to do for a
 * run with an open pull request, also one that was handed to a person, or that
 * waits for something outside the code, a free machine, an issue or a
 * pull request. Called with the issue's lock.
 */
async function resumeWith(
  db: Db,
  issueId: string,
  commentId: string,
  by: Decider,
  now: Date,
): Promise<void> {
  const issue = await db.issue.findUniqueOrThrow({ where: { id: issueId } })
  if (issue.status === "closed") return
  const asking = await waitingRun(db, issueId)
  const runs = await db.fixRun.findMany({
    where: {
      issueId,
      OR: [
        { state: { in: ["pr_open", "pr_for_human", "waiting_outside"] } },
        { state: "queued", waitingForIssueId: { not: null } },
        { state: "queued", waitingForPull: { not: null } },
        { state: "waiting_ci", ciState: { in: [CI.queued, CI.batch] } },
        { id: asking?.id ?? "" },
      ],
      sessionId: { not: null },
      deliveries: { none: { commentId } },
    },
    orderBy: { number: "asc" },
  })
  const fixable = asking
    ? (await fixRepos(db, issue.appId)).map((repo) => repo.id)
    : []
  for (const run of runs) {
    if (run.state === "pr_for_human") {
      // A later run took its place.
      const later = await db.fixRun.count({
        where: {
          issueId,
          repoId: run.repoId,
          reproduceOnly: false,
          number: { gt: run.number },
        },
      })
      if (later > 0) continue
    }
    if (run.state !== "paused" && run.state !== "abandoned") {
      await resumeRun(db, run, RESUME.commented(by.name), now)
      continue
    }
    // Moved on, or fixing was switched off there: a person chooses where.
    if (issue.status !== "waiting_review" || !fixable.includes(run.repoId)) {
      continue
    }
    if (!(await resumeRun(db, run, RESUME.answered(by.name), now))) continue
    await db.issue.update({
      where: { id: issueId },
      data: { status: "fix_running" },
    })
    await db.verdict.updateMany({
      where: { issueId, state: "awaiting_review" },
      data: { state: "replaced" },
    })
  }
}

/** For a run already at work: what came in while its session was starting. */
export async function deliverWaiting(db: Db, run: FixRun): Promise<void> {
  if (!run.sessionId) return
  await withIssueLock(run.issueId, async () => {
    for (const comment of await issueComments(db, run.issueId)) {
      await send(db, run, comment)
    }
  })
}

/** When a run of the issue last ended or asked something. */
async function lastStop(db: Db, issueId: string): Promise<Date | null> {
  const runs = await db.fixRun.findMany({
    where: { issueId },
    select: { finishedAt: true, timeline: true },
  })
  const times = runs.flatMap((run) =>
    [run.finishedAt, eventAt(run, ABANDON.asked)].filter((at) => at !== null),
  )
  return times.length > 0
    ? new Date(Math.max(...times.map((at) => at.getTime())))
    : null
}

export async function addFixerComment(
  db: Db,
  input: {
    issueId: string
    body: string
    by: Decider
    now: Date
    /**
     * The same words from this person are not added again, however old, until
     * a run of the issue ends or asks: after that they answer something new.
     */
    once?: boolean
    /** Only kept: a session that waits does not go on with it. */
    saveOnly?: boolean
  },
): Promise<Result<{ sentTo: number[]; failed: number[] }>> {
  const { issueId, body, by, now, once, saveOnly } = input
  return withIssueLock(issueId, async () => {
    const since = once
      ? await lastStop(db, issueId)
      : new Date(now.getTime() - REPEAT_MS)
    const before = await db.activityEntry.findFirst({
      where: {
        issueId,
        type: "fixer_comment",
        body,
        authorId: by.userId,
        ...(since ? { createdAt: { gt: since } } : {}),
      },
      include: {
        deliveries: { include: { fixRun: { select: { number: true } } } },
      },
    })
    if (before) {
      if (!saveOnly) await resumeWith(db, issueId, before.id, by, now)
      const numbers = (sent: boolean) =>
        before.deliveries
          .filter((row) => (sent ? row.sentAt !== null : row.failed))
          .map((row) => row.fixRun.number)
      return ok({ sentTo: numbers(true), failed: numbers(false) })
    }
    // Every run gets all of them, so together they have to fit a task.
    const used = (await issueComments(db, issueId)).reduce(
      (total, row) => total + sizeOf(row.body),
      0,
    )
    if (used + sizeOf(body) > COMMENTS_MAX) {
      return fail("INVALID", COMMENTS.tooMuch(COMMENTS_MAX), {
        field: "text",
      })
    }
    const comment = await db.activityEntry.create({
      data: {
        issueId,
        type: "fixer_comment",
        authorId: by.userId,
        authorName: by.name,
        body,
        createdAt: now,
      },
    })
    const runs = await db.fixRun.findMany({
      where: {
        issueId,
        state: { in: LISTENING },
        sessionId: { not: null },
      },
      orderBy: { number: "asc" },
    })
    const sentTo: number[] = []
    const failed: number[] = []
    for (const run of runs) {
      const sent = await send(db, run, comment)
      if (sent !== null) (sent ? sentTo : failed).push(run.number)
    }
    if (!saveOnly) await resumeWith(db, issueId, comment.id, by, now)
    return ok({ sentTo, failed })
  })
}
