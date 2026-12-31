import { fixerConfigured } from "@/lib/core/fix/fixer"
import { wakeRepo } from "@/lib/core/fix/queue"
import { usedBy } from "@/lib/core/repos/links"
import type { Db, DbTx } from "@/lib/db"
import type {
  Organization,
  Repo,
  TriageSession,
} from "@/lib/generated/prisma/client"
import type { TriageState } from "@/lib/generated/prisma/enums"
import { BY_SESSION, TRIAGE_OFF } from "@/lib/strings/review"

import { llmConfig } from "./llm"

/**
 * Triage by sessions: what is put in the queue, and how one of it ends. There
 * is no queue of its own: a session starts in a repository, so each one waits in
 * that repository's queue, among its fixes (`fix/runner.ts`). What such a
 * session does is in `sessions.ts`, and which issues get one in `who-reads.ts`.
 */

/** It holds one of its repository's places. */
export const TRIAGE_BUSY: TriageState[] = ["starting", "running"]
export const TRIAGE_ACTIVE: TriageState[] = ["queued", ...TRIAGE_BUSY]

/** The `where` for review runs with a process at work: no session's. */
export const NO_SESSIONS = { sessions: { none: {} } } as const

type Of = Pick<Organization, "id" | "triageBy">

/**
 * Where the sessions of an app's issues start. Where fixing is on they are
 * known to work, so another app's such repository goes before one of its own
 * without. The session reads nothing there.
 */
export async function triageRepo(
  db: Db,
  { orgId, appId }: { orgId: string; appId?: string },
): Promise<Repo | null> {
  // The providers start sessions in repositories on GitHub alone.
  const where = { orgId, connection: { provider: "github" as const } }
  const own = appId ? usedBy(appId) : null
  const works = { fixingEnabled: true }
  for (const more of [
    ...(own ? [{ ...own, ...works }] : []),
    works,
    ...(own ? [own] : []),
    {},
  ]) {
    const repo = await db.repo.findFirst({
      where: { ...where, ...more },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    })
    if (repo) return repo
  }
  return null
}

/** Why an organization's triage cannot run, or null. */
export async function triageOff(db: Db, org: Of): Promise<string | null> {
  if (org.triageBy === "api") return llmConfig().enabled ? null : TRIAGE_OFF
  if (!(await fixerConfigured(db))) return BY_SESSION.noProvider
  return (await triageRepo(db, { orgId: org.id })) ? null : BY_SESSION.noRepo
}

type Waiting = { id: string; repoId: string }

/** Where each of these issues goes. */
export async function placeIssues(
  db: Db,
  orgId: string,
  ids: string[],
): Promise<Waiting[]> {
  const issues = await db.issue.findMany({
    where: { id: { in: ids } },
    select: { id: true, appId: true },
  })
  const repos = new Map<string, string | undefined>()
  for (const appId of new Set(issues.map((issue) => issue.appId))) {
    repos.set(appId, (await triageRepo(db, { orgId, appId }))?.id)
  }
  // In the order they were given.
  return ids.flatMap((id) => {
    const issue = issues.find((one) => one.id === id)
    const repoId = issue && repos.get(issue.appId)
    return repoId ? [{ id, repoId }] : []
  })
}

/** Puts a review run's issues in line. `wakeQueues` once this is stored. */
export async function queueSessions(
  db: DbTx,
  run: { id: string; orgId: string },
  waiting: Waiting[],
  now: Date,
): Promise<void> {
  await db.triageSession.createMany({
    data: waiting.map(({ id, repoId }, index) => ({
      orgId: run.orgId,
      repoId,
      issueId: id,
      reviewRunId: run.id,
      activeKey: id,
      // The oldest goes first, so they keep their order.
      createdAt: new Date(now.getTime() + index),
    })),
  })
}

export async function wakeQueues(db: Db, waiting: Waiting[]): Promise<void> {
  for (const repoId of new Set(waiting.map((one) => one.repoId))) {
    await wakeRepo(db, repoId, "triage")
  }
}

/**
 * One is over: `kind` is its verdict. Its review run counts it, and is over with
 * the last one. False: somebody else ended it first.
 */
export async function endTriage(
  db: Db,
  { id, reviewRunId }: Pick<TriageSession, "id" | "reviewRunId">,
  end: {
    state: "done" | "failed" | "cancelled"
    kind?: string
    error?: string
  },
  now: Date,
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    // First, as two sessions of one run can end at the same time.
    await tx.$queryRaw`SELECT "id" FROM "ReviewRun" WHERE "id" = ${reviewRunId} FOR UPDATE`
    const { count } = await tx.triageSession.updateMany({
      where: { id, state: { in: TRIAGE_ACTIVE } },
      data: {
        state: end.state,
        activeKey: null,
        blockedOn: null,
        error: end.error ?? null,
        finishedAt: now,
      },
    })
    if (count === 0) return false
    const run = await tx.reviewRun.findUniqueOrThrow({
      where: { id: reviewRunId },
    })
    const left = await tx.triageSession.findMany({
      where: { reviewRunId, state: { in: TRIAGE_ACTIVE } },
      orderBy: { createdAt: "asc" },
      select: { issueId: true },
    })
    const counts = run.counts as Record<string, number>
    await tx.reviewRun.update({
      where: { id: reviewRunId },
      data: {
        pending: left.map(({ issueId }) => issueId),
        ...(end.kind
          ? {
              issuesReviewed: run.issuesReviewed + 1,
              counts: { ...counts, [end.kind]: (counts[end.kind] ?? 0) + 1 },
            }
          : {}),
        ...(end.error ? { error: end.error } : {}),
        ...(left.length === 0 && !run.finishedAt ? { finishedAt: now } : {}),
      },
    })
    return true
  })
}
