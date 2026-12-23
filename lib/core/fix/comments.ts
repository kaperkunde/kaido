import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Decider } from "@/lib/core/contracts/seams"
import { withIssueLock } from "@/lib/core/issues/lock"
import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"
import { COMMENTS } from "@/lib/strings/fix"

import { getFixer } from "./fixer"
import { scrub } from "./scrub"

/**
 * What an admin writes for the fixer. A running session gets it at once; every
 * later run has it in its task. A FixerDelivery row is made before anything is
 * sent, so no session gets a comment twice.
 */

/** With a trusted request of the longest kind, these still fit one task. */
export const COMMENTS_MAX = 5000
/** What each one takes in a task besides its words. */
const HEADING = 20
const sizeOf = (body: string) => scrub(body).length + HEADING
/** The same words twice within this long is a double click. */
const REPEAT_MS = 60 * 1000

/** A session that can take a message. */
const LISTENING = ["session_running", "blocked"] as const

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
      state: { in: [...LISTENING] },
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
  await db.fixerDelivery.update({
    where: { commentId_fixRunId: key },
    // The time it went in, or later: a session's message from before it did
    // not answer it.
    data: sent.ok ? { sentAt: new Date() } : { failed: true },
  })
  return sent.ok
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

export async function addFixerComment(
  db: Db,
  input: {
    issueId: string
    body: string
    by: Decider
    now: Date
    /**
     * The same words from this person are not added again, however old, until
     * a run of the issue ends: after that they answer something new.
     */
    once?: boolean
  },
): Promise<Result<{ sentTo: number[]; failed: number[] }>> {
  const { issueId, body, by, now, once } = input
  return withIssueLock(issueId, async () => {
    const ended = once
      ? await db.fixRun.findFirst({
          where: { issueId, finishedAt: { not: null } },
          orderBy: { finishedAt: "desc" },
          select: { finishedAt: true },
        })
      : null
    const since = once ? ended?.finishedAt : new Date(now.getTime() - REPEAT_MS)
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
        state: { in: [...LISTENING] },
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
    return ok({ sentTo, failed })
  })
}
