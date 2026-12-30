import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Decider } from "@/lib/core/contracts/seams"
import { endApproval } from "@/lib/core/fix/end"
import { liveRun } from "@/lib/core/fix/live"
import { notifyWatchers } from "@/lib/core/notify"
import { followByEmail } from "@/lib/core/portal/confirm"
import { cleanEmail } from "@/lib/core/portal/shared"
import { askToTryAgain, lastFix } from "@/lib/core/review/try-again"
import type { Db } from "@/lib/db"
import { WATCH } from "@/lib/strings/review"

import { withIssueLock } from "./lock"

/** What a person does to an issue besides deciding it. */

/** The same words twice within this long is a double click. */
const REPEAT_MS = 60 * 1000

async function repeated(
  db: Db,
  issueId: string,
  type: "note" | "reply",
  body: string,
  by: Decider,
  now: Date,
) {
  return db.activityEntry.findFirst({
    where: {
      issueId,
      type,
      body,
      authorId: by.userId,
      createdAt: { gt: new Date(now.getTime() - REPEAT_MS) },
    },
  })
}

type Written = { issueId: string; body: string; by: Decider; now: Date }

/** For the team only. */
export async function addNote(db: Db, input: Written): Promise<Result> {
  const { issueId, body, by, now } = input
  return withIssueLock(issueId, async () => {
    if (await repeated(db, issueId, "note", body, by, now)) return ok()
    await db.activityEntry.create({
      data: {
        issueId,
        type: "note",
        authorId: by.userId,
        authorName: by.name,
        body,
        createdAt: now,
      },
    })
    return ok()
  })
}

/** Sent to the watchers, each through their own channel. */
export async function replyToWatchers(
  db: Db,
  input: Written,
): Promise<Result<{ sentTo: number }>> {
  const { issueId, body, by, now } = input
  return withIssueLock(issueId, async () => {
    const before = await repeated(db, issueId, "reply", body, by, now)
    if (before) return ok({ sentTo: before.sentToCount ?? 0 })
    const notified = await notifyWatchers(db, {
      issueId,
      kind: "reply",
      body,
    })
    if (!notified.ok) return notified
    await db.activityEntry.create({
      data: {
        issueId,
        type: "reply",
        authorId: by.userId,
        authorName: by.name,
        body,
        sentToCount: notified.queued,
        createdAt: now,
      },
    })
    return ok({ sentTo: notified.queued })
  })
}

/** Somebody who gets the issue's news by email from now on. */
export async function addWatcher(
  db: Db,
  input: { issueId: string; email: string; by: Decider; now: Date },
): Promise<Result<{ already: boolean }>> {
  const { issueId, by, now } = input
  const email = cleanEmail(input.email)
  if (!email) return fail("INVALID", WATCH.badEmail, { field: "email" })
  return withIssueLock(issueId, async () => {
    const issue = await db.issue.findUnique({ where: { id: issueId } })
    if (!issue) return fail("NOT_FOUND", "That issue does not exist.")
    const outcome = await followByEmail(db, issue, email, now)
    if (outcome === "blocked") {
      return fail("CONFLICT", WATCH.blocked, { field: "email" })
    }
    if (outcome === "already") return ok({ already: true })
    await db.activityEntry.create({
      data: {
        issueId,
        type: "status",
        authorId: by.userId,
        authorName: by.name,
        // Never the address.
        body: WATCH.activity,
        createdAt: now,
      },
    })
    return ok({ already: false })
  })
}

export async function reopenIssue(
  db: Db,
  input: { issueId: string; by: Decider; now: Date },
): Promise<Result<{ already: boolean }>> {
  const { issueId, by, now } = input
  return withIssueLock(issueId, async () => {
    const issue = await db.issue.findUnique({ where: { id: issueId } })
    if (!issue) return fail("NOT_FOUND", "That issue does not exist.")
    if (issue.status !== "closed") return ok({ already: true })
    // The fixer had it: a pull request that is still there is what it is at,
    // else a person says whether it tries again. Any other is triage's.
    const live = issue.fixerSince ? await liveRun(db, issueId) : null
    await db.$transaction(async (tx) => {
      await tx.issue.update({
        where: { id: issueId },
        data: {
          status: live
            ? "fix_running"
            : issue.appRouting
              ? "new"
              : issue.appUndecided
                ? "waiting_review"
                : "open",
          closeReason: null,
          closedAt: null,
          openedAt: now,
          duplicateOfId: null,
          heldAt: null,
          heldById: null,
          heldByName: null,
          // Looked at again on the next run.
          lastReviewedAt: null,
        },
      })
      await endApproval(tx, issueId)
    })
    await db.activityEntry.create({
      data: {
        issueId,
        type: "status",
        authorId: by.userId,
        authorName: by.name,
        body: "Reopened",
        createdAt: now,
      },
    })
    if (issue.fixerSince && !live && !issue.mainBranch) {
      await askToTryAgain(db, issueId, await lastFix(db, issueId), now, true)
    }
    return ok({ already: false })
  })
}
