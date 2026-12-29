import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Decider } from "@/lib/core/contracts/seams"
import { pausePull, pauseRuns } from "@/lib/core/fix/pause-held"
import { takeOutOfLine } from "@/lib/core/batches/control"
import { wakeRepo } from "@/lib/core/fix/queue"
import { UNFINISHED_STATES } from "@/lib/core/fix/states"
import { PULL_ACTIVE } from "@/lib/core/pulls/store"
import type { Db } from "@/lib/db"
import type { Verdict } from "@/lib/generated/prisma/client"
import { HOLD_WORDS, STATE_ERRORS } from "@/lib/strings/state"

import { withIssueLock } from "./lock"

/**
 * A person's Hold. It lies over the issue: what it was at, its question and its
 * runs stay as they are, so Resume puts it back where it was. No schedule, no
 * report and no comment ends it. A hold that waits for another issue is
 * something else: that one is a wait, and ends by itself.
 */

type Input = { issueId: string; by: Decider; now: Date }

const note = (db: Db, { issueId, by, now }: Input, body: string) =>
  db.activityEntry.create({
    data: {
      issueId,
      type: "status",
      authorId: by.userId,
      authorName: by.name,
      body,
      createdAt: now,
    },
  })

/** With the issue's lock. */
export async function hold(
  db: Db,
  input: Input & { reasoning?: string },
): Promise<Result<{ already: boolean; verdict: Verdict }>> {
  const { issueId, by, now, reasoning = "" } = input
  const issue = await db.issue.findUnique({ where: { id: issueId } })
  if (!issue) return fail("NOT_FOUND", "That issue does not exist.")
  if (issue.status === "closed") return fail("CONFLICT", STATE_ERRORS.closed)
  if (issue.heldAt) {
    const verdict = await db.verdict.findFirst({
      where: { issueId, kind: "hold", source: "human" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    })
    if (verdict) return ok({ already: true, verdict })
  }
  // First, so that no pass takes a run up again in between.
  await db.issue.update({
    where: { id: issueId },
    data: {
      heldAt: issue.heldAt ?? now,
      heldById: by.userId,
      heldByName: by.name,
    },
  })
  const paused = await pauseRuns(db, issueId, by.name, now)
  if (!paused.ok) {
    await db.issue.update({
      where: { id: issueId },
      data: { heldAt: null, heldById: null, heldByName: null },
    })
    return paused
  }
  // For the record alone: what is asked of a person still stands behind it.
  const verdict = await db.verdict.create({
    data: {
      issueId,
      source: "human",
      kind: "hold",
      reasoning,
      state: "replaced",
      decidedById: by.userId,
      decidedAt: now,
      createdAt: now,
    },
  })
  await note(db, input, HOLD_WORDS.held)
  return ok({ already: false, verdict })
}

export const holdIssue = (db: Db, input: Input & { reasoning?: string }) =>
  withIssueLock(input.issueId, () => hold(db, input))

/** With the issue's lock. Also when a person decides something else. */
export async function endHold(db: Db, input: Input): Promise<boolean> {
  const { count } = await db.issue.updateMany({
    where: { id: input.issueId, heldAt: { not: null } },
    data: { heldAt: null, heldById: null, heldByName: null },
  })
  if (count === 0) return false
  await note(db, input, HOLD_WORDS.resumed)
  const runs = await db.fixRun.findMany({
    where: { issueId: input.issueId, state: { in: UNFINISHED_STATES } },
    distinct: ["repoId"],
    select: { repoId: true },
  })
  for (const { repoId } of runs) await wakeRepo(db, repoId, "hold ended")
  return true
}

export async function resumeIssue(
  db: Db,
  input: Input,
): Promise<Result<{ already: boolean }>> {
  return withIssueLock(input.issueId, async () => {
    const issue = await db.issue.findUnique({ where: { id: input.issueId } })
    if (!issue) return fail("NOT_FOUND", "That issue does not exist.")
    if (issue.status === "closed") return fail("CONFLICT", STATE_ERRORS.closed)
    return ok({ already: !(await endHold(db, input)) })
  })
}

type Pull = { orgId: string; repoId: string; number: number }

/** The open issue whose fix a pull request is. Its hold is the pull request's. */
export async function issueOfPull(
  db: Db,
  { repoId, number }: { repoId: string; number: number },
): Promise<string | null> {
  const run = await db.fixRun.findFirst({
    where: {
      repoId,
      prNumber: number,
      reproduceOnly: false,
      issue: { status: { not: "closed" } },
    },
    orderBy: { number: "desc" },
    select: { issueId: true },
  })
  return run?.issueId ?? null
}

export async function holdPull(
  db: Db,
  input: Pull & { by: Decider; now: Date },
): Promise<Result<{ already: boolean }>> {
  const { repoId, number, by, now } = input
  const repo = await db.repo.findFirst({
    where: { id: repoId, orgId: input.orgId },
  })
  if (!repo) return fail("NOT_FOUND", "That repository does not exist.")
  const issueId = await issueOfPull(db, input)
  if (issueId) return holdIssue(db, { issueId, by, now })
  const { count } = await db.pullHold.createMany({
    data: [
      { repoId, prNumber: number, byId: by.userId, byName: by.name, at: now },
    ],
    skipDuplicates: true,
  })
  if (count === 0) return ok({ already: true })
  const out = await takeOutOfLine(db, { repoId, number, by: by.name, now })
  if (!out.ok) {
    await db.pullHold.deleteMany({ where: { repoId, prNumber: number } })
    return out
  }
  await pausePull(db, { repoId, prNumber: number }, by.name, now)
  return ok({ already: false })
}

export async function resumePull(
  db: Db,
  input: Pull & { by: Decider; now: Date },
): Promise<Result<{ already: boolean }>> {
  const { repoId, number, by, now } = input
  const issueId = await issueOfPull(db, input)
  const issue = issueId
    ? await resumeIssue(db, { issueId, by, now })
    : ok({ already: true })
  if (!issue.ok) return issue
  const { count } = await db.pullHold.deleteMany({
    where: { repoId, prNumber: number, repo: { orgId: input.orgId } },
  })
  const waits = await db.pullRun.count({
    where: { repoId, prNumber: number, state: { in: PULL_ACTIVE } },
  })
  if (count > 0 && waits > 0) await wakeRepo(db, repoId, "hold ended")
  return ok({ already: issue.already && count === 0 })
}
