import { ok, type Result } from "@kaperkunde/next-kit"

import { replyRule } from "@/lib/core/chat/reply-rule"
import { withIssueLock } from "@/lib/core/issues/lock"
import { fixRepos } from "@/lib/core/review/execute"
import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"
import { ABANDON, COMMENTS, RESUME } from "@/lib/strings/fix"

import { waitingRun } from "./abandon"
import { toldOfTools } from "./ask-call"
import { landing } from "./delivery"
import { fixerOf } from "./fixer"
import { limitInError } from "./limit"
import { answerHeld } from "./question"
import { resumeRun } from "./queue"
import { scrub } from "./scrub"
import { CI, LISTENING, STARTED } from "./states"
import { eventAt, move } from "./store"

/**
 * What an admin writes for the fixer. A running session gets it at once, or
 * after its turn where its provider takes none before that; one that waits for an answer, or whose pull request is open, goes on with it;
 * every later run has it in its task. A FixerDelivery row is made before anything is
 * sent, so no session gets a comment twice.
 */

type By = { userId: string | null; name: string }

/**
 * Beside the longest trusted request these fit one task. Where instructions or
 * notes take that room, the newest go in a message (`fitComments`).
 */
export const COMMENTS_MAX = 5000
/** What each one takes in a task besides its words. */
const HEADING = 20
const sizeOf = (body: string) => scrub(body).length + HEADING
/** The same words twice within this long is a double click. */
export const REPEAT_MS = 60 * 1000

export function issueComments(db: Db, issueId: string) {
  return db.activityEntry.findMany({
    where: { issueId, type: "fixer_comment" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, body: true },
  })
}

/**
 * What a task takes of them: the newest that fit, oldest first. The older ones
 * count as handed over, so none is sent on its own later.
 */
export async function taskComments(
  db: Db,
  issueId: string,
  { tools }: { tools: boolean },
) {
  const all = await issueComments(db, issueId)
  let used = 0
  let from = all.length
  while (from > 0) {
    used += sizeOf(all[from - 1]!.body)
    if (used > COMMENTS_MAX && from < all.length) break
    from--
  }
  const ids = all.map(({ id }) => id)
  return {
    shown: all.slice(from),
    older: ids.slice(0, from),
    /** What a session answers in the chat, or null. */
    rule: await ruleFor(db, ids, tools),
  }
}

/** With these goes that a person waits for an answer in the chat. */
async function ruleFor(
  db: Db,
  ids: string[],
  tools: boolean,
): Promise<string | null> {
  const waiting = await db.message.count({
    where: { activityId: { in: ids }, from: "person", state: "waiting" },
  })
  return waiting > 0 ? replyRule(tools) : null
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
 * Sends one comment to a run's session, once. "later": it took none now, and
 * gets it after its turn. Null: it was already tried, or the session is no
 * longer at work.
 */
async function send(
  db: Db,
  run: FixRun,
  comment: { id: string; body: string },
): Promise<"sent" | "failed" | "later" | null> {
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
  const rule = await ruleFor(db, [comment.id], toldOfTools(run))
  const sent = await (
    await fixerOf(db, run)
  ).send(
    run.sessionId!,
    [COMMENTS.message, scrub(comment.body), ...(rule ? [rule] : [])].join(
      "\n\n",
    ),
  )
  // Not lost: it goes in with the message that lets the session go on.
  if (notTakenNow(sent)) {
    await unclaim(db, run.id, [comment.id])
    return "later"
  }
  await db.fixerDelivery.update({
    where: { commentId_fixRunId: key },
    // The time it went in, or later: a session's message from before it did
    // not answer it.
    data: sent.ok ? { sentAt: new Date() } : { failed: true },
  })
  return sent.ok ? "sent" : "failed"
}

/** When the run's session last got a message from Kaido while it was at work. */
export async function lastSent(db: Db, runId: string): Promise<Date | null> {
  const [{ _max }, run] = await Promise.all([
    db.fixerDelivery.aggregate({
      where: { fixRunId: runId },
      _max: { sentAt: true },
    }),
    db.fixRun.findUnique({
      where: { id: runId },
      select: { toldConfidentialAt: true, toldChangeAt: true, timeline: true },
    }),
  ])
  const times = [
    _max.sentAt,
    run?.toldConfidentialAt ?? null,
    // At its start that is only from when on it counts: nothing was sent.
    run?.toldChangeAt && run.toldChangeAt > (eventAt(run, STARTED) ?? 0)
      ? run.toldChangeAt
      : null,
  ]
  return times.reduce((a, b) => (a && b ? (a > b ? a : b) : (a ?? b)))
}

/** Refused for its running turn, or for the usage limit: nothing went in. */
const notTakenNow = (sent: Result): boolean =>
  !sent.ok &&
  (sent.code === "CONFLICT" || limitInError(sent.message, new Date()) !== null)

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

/** A new session of the run has not had these, whatever the last one had. */
export async function forgetDelivery(db: Db, runId: string, ids: string[]) {
  await db.fixerDelivery.deleteMany({
    where: { fixRunId: runId, commentId: { in: ids } },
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
    const rule = await ruleFor(db, ids, toldOfTools(run))
    const sent = await (
      await fixerOf(db, run)
    ).send(
      run.sessionId!,
      [
        message(comments.map((comment) => scrub(comment.body))),
        ...(rule ? [rule] : []),
      ].join("\n\n"),
    )
    if (sent.ok) await markSent(db, run.id, ids, new Date())
    else if (notTakenNow(sent)) await unclaim(db, run.id, ids)
    else await markFailed(db, run.id, ids)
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
 * waits for something outside the code, a free machine, an issue, a
 * pull request or an answer about a tool. Called with the issue's lock.
 */
async function resumeWith(
  db: Db,
  issueId: string,
  commentId: string,
  by: By,
  now: Date,
): Promise<boolean> {
  const issue = await db.issue.findUniqueOrThrow({ where: { id: issueId } })
  // On hold nothing goes on: it is read once a person resumes it.
  if (issue.status === "closed" || issue.heldAt) return false
  let goesOn = false
  const asking = await waitingRun(db, issueId)
  const runs = await db.fixRun.findMany({
    where: {
      issueId,
      OR: [
        { state: { in: ["pr_open", "pr_for_human", "waiting_outside"] } },
        { state: "queued", waitingForIssueId: { not: null } },
        { state: "queued", waitingForPull: { not: null } },
        { state: "queued", waitingForTools: true },
        {
          state: "waiting_ci",
          ciState: { in: [CI.queued, CI.batch, CI.permission] },
        },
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
      if (await resumeRun(db, run, RESUME.commented(by.name), now)) {
        goesOn = true
      }
      continue
    }
    // Moved on: a person chooses.
    if (issue.status !== "waiting_review") continue
    if (!fixable.includes(run.repoId)) {
      await holdAnswer(db, run, by, now)
      goesOn = true
      continue
    }
    if (await resumeRun(db, run, RESUME.answered(by.name), now)) {
      goesOn = true
      await questionSettled(db, issueId)
    }
  }
  return goesOn
}

/** The run that asked goes on, so the issue asks nothing any more. */
export async function questionSettled(db: Db, issueId: string) {
  await db.issue.update({
    where: { id: issueId },
    data: { status: "fix_running" },
  })
  await db.verdict.updateMany({
    where: { issueId, state: "awaiting_review" },
    data: { state: "replaced" },
  })
}

/**
 * Fixing is off where it asked: the run keeps that it was answered, and waits.
 * Only a paused run, as any other decision ends that one, and its answer.
 */
async function holdAnswer(db: Db, run: FixRun, by: By, now: Date) {
  if (run.state !== "paused" || answerHeld(run)) return
  const { fullName } = await db.repo.findUniqueOrThrow({
    where: { id: run.repoId },
    select: { fullName: true },
  })
  await move(
    db,
    run,
    {},
    now,
    RESUME.answered(by.name),
    RESUME.held(fullName),
    { held: true },
  )
}

/**
 * Runs whose question was answered while fixing was off go on once it is on
 * again. Looked for by the tick, as a repository can come back in more ways
 * than one.
 */
export async function resumeHeld(db: Db, now: Date): Promise<void> {
  const held = await db.fixRun.findMany({
    where: {
      state: "paused",
      timeline: { array_contains: [{ held: true }] },
      issue: { status: "waiting_review" },
      repo: { fixingEnabled: true },
    },
    orderBy: { number: "asc" },
    select: { issueId: true },
  })
  for (const { issueId } of held) {
    await withIssueLock(issueId, async () => {
      const issue = await db.issue.findUniqueOrThrow({ where: { id: issueId } })
      const run = await waitingRun(db, issueId)
      if (issue.status !== "waiting_review" || !run || !answerHeld(run)) return
      const repos = await fixRepos(db, issue.appId)
      if (!repos.some((repo) => repo.id === run.repoId)) return
      const repo = await db.repo.findUniqueOrThrow({
        where: { id: run.repoId },
      })
      // It may have come back with other rules: never more than they allow.
      let lands = run.strategy
      if (!run.prNumber && lands !== "branch_only") {
        lands = landing(repo, lands)
        // It would merge into a branch the repository no longer names.
        if (lands === "merge_dev" && repo.targetBranch !== run.targetBranch) {
          lands = "pr"
        }
      }
      const resumed = await resumeRun(db, run, RESUME.fixingOn, now, {
        strategy: lands,
        deliveryByRules: run.deliveryByRules && lands === run.strategy,
      })
      if (resumed) await questionSettled(db, issueId)
    })
  }
}

/** For a run already at work: what came in while its session was starting. */
export async function deliverWaiting(db: Db, run: FixRun): Promise<void> {
  if (!run.sessionId) return
  await withIssueLock(run.issueId, async () => {
    for (const comment of await issueComments(db, run.issueId)) {
      // In their order: the others wait behind it.
      if ((await send(db, run, comment)) === "later") return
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
    /** Null: somebody without an account here, whom the team trusts. */
    by: { userId: string | null; name: string }
    now: Date
    /** The chat's message with the same words: its answer goes there. */
    messageId?: string
    /**
     * The same words from this person are not added again, however old, until
     * a run of the issue ends or asks: after that they answer something new.
     * Without it only a double click is one comment, and in the chat none is.
     */
    once?: boolean
    /** Only kept: a session that waits does not go on with it. */
    saveOnly?: boolean
  },
): Promise<
  Result<{
    sentTo: number[]
    failed: number[]
    /** Their session gets it after the turn it is at. */
    later: number[]
    /** A run has it, or takes it up in its turn. */
    taken: boolean
    /** It was there already. */
    repeated: boolean
  }>
> {
  const { issueId, body, by, now, once, saveOnly, messageId } = input
  const inChat = async (activityId: string) => {
    if (!messageId) return
    await db.message.update({ where: { id: messageId }, data: { activityId } })
  }
  return withIssueLock(issueId, async () => {
    const since = once
      ? await lastStop(db, issueId)
      : new Date(now.getTime() - REPEAT_MS)
    // In the chat the same words again are something new: "yes", to the next
    // question.
    const isNew = Boolean(messageId) && !once
    const before = isNew
      ? null
      : await db.activityEntry.findFirst({
          where: {
            issueId,
            type: "fixer_comment",
            body,
            authorId: by.userId,
            ...(since ? { createdAt: { gt: since } } : {}),
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          include: {
            deliveries: { include: { fixRun: { select: { number: true } } } },
          },
        })
    if (before) {
      await inChat(before.id)
      const goesOn = saveOnly
        ? false
        : await resumeWith(db, issueId, before.id, by, now)
      const numbers = (sent: boolean) =>
        before.deliveries
          .filter((row) => (sent ? row.sentAt !== null : row.failed))
          .map((row) => row.fixRun.number)
      const sentTo = numbers(true)
      return ok({
        sentTo,
        failed: numbers(false),
        later: [],
        taken: goesOn || sentTo.length > 0,
        repeated: true,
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
    await inChat(comment.id)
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
    const later: number[] = []
    for (const run of runs) {
      const sent = await send(db, run, comment)
      if (sent) ({ sent: sentTo, failed, later })[sent].push(run.number)
    }
    const goesOn = saveOnly
      ? false
      : await resumeWith(db, issueId, comment.id, by, now)
    return ok({
      sentTo,
      failed,
      later,
      taken: goesOn || sentTo.length > 0,
      repeated: false,
    })
  })
}
