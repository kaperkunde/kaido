import { outOfBudgetUntil } from "@/lib/core/model/state"
import type { Db } from "@/lib/db"
import { env } from "@/lib/env"
import type { IssueStatus, Organization } from "@/lib/generated/prisma/client"

import { aliveRuns } from "./alive"
import { dueKey, nextDue } from "./schedule"
import { NO_SESSIONS, triageOff } from "./session-queue"
import { modelAway, readable } from "./who-reads"

/** Where the AI issue reviewer is with a new issue. */

/** From this long before a scheduled run, there is no point in asking. */
const SOON_MS = 5 * 60 * 1000
/** After a run with an error, new issues wait this long for the next try. */
const RETRY_MS = 15 * 60 * 1000

export const PROGRESS_STATES = [
  "running",
  "soon",
  "scheduled",
  "unscheduled",
  "off",
] as const

export type ReviewProgress = {
  state: (typeof PROGRESS_STATES)[number]
  /** scheduled: when the run starts. */
  at: string | null
}

/** The scheduler's claim on an organization's review of one period. */
export const claimName = (orgId: string) => `review:${orgId}`

/** A run is looking at this issue now, or will before it ends. */
export async function isBeingReviewed(
  db: Db,
  issue: { id: string; orgId: string },
  now: Date,
): Promise<boolean> {
  const runs = await db.reviewRun.count({
    where: { ...aliveRuns(issue.orgId, now), pending: { has: issue.id } },
  })
  return runs > 0
}

/** The issues a run has in hand, a review of one issue too. */
export async function issuesInHand(
  db: Db,
  orgId: string,
  now: Date,
): Promise<Set<string>> {
  const runs = await db.reviewRun.findMany({
    where: aliveRuns(orgId, now),
    select: { pending: true },
  })
  return new Set(runs.flatMap((run) => run.pending))
}

/**
 * A run for issues that came in is under way: the scheduled one waits. Not for
 * one by sessions: what it has in hand is in line, and more can join that.
 */
export async function arrivalRunGoesOn(
  db: Db,
  orgId: string,
  now: Date,
): Promise<boolean> {
  const runs = await db.reviewRun.count({
    where: {
      AND: [aliveRuns(orgId, now), { trigger: "arrival" }, NO_SESSIONS],
    },
  })
  return runs > 0
}

/**
 * Until when new issues are not reviewed on arrival, as the last run failed.
 * Without it, a model that is down would be asked every minute.
 */
export async function arrivalRetry(
  db: Db,
  orgId: string,
  now: Date,
): Promise<Date | null> {
  const last = await db.reviewRun.findFirst({
    where: { orgId, trigger: { not: "single" }, finishedAt: { not: null } },
    orderBy: { startedAt: "desc" },
    select: { error: true, finishedAt: true },
  })
  if (!last?.error || !last.finishedAt) return null
  const at = new Date(last.finishedAt.getTime() + RETRY_MS)
  return at > now ? at : null
}

/** What holds for a new issue that no run has in hand. */
async function upcoming(
  db: Db,
  org: Organization,
  now: Date,
  runGoesOn: boolean,
): Promise<ReviewProgress> {
  const orgId = org.id
  if (await triageOff(db, org)) return { state: "off", at: null }
  if (env().KAIDO_SCHEDULER === "off") return { state: "unscheduled", at: null }
  const retry = org.reviewOnArrival ? await arrivalRetry(db, orgId, now) : null
  if (org.reviewOnArrival && !retry) return { state: "soon", at: null }
  const planned = nextDue(org, now)
  const next = retry && (!planned || retry < planned) ? retry : planned
  if (!next) return { state: "unscheduled", at: null }
  const key = dueKey(org, now)
  if (key && !runGoesOn) {
    const claim = await db.jobRun.findUnique({
      where: { name_runKey: { name: claimName(orgId), runKey: key } },
    })
    // Not taken yet: the next tick does. Taken a moment ago: it is starting.
    const starting =
      !claim ||
      (!claim.finishedAt && now.getTime() - claim.startedAt.getTime() < SOON_MS)
    if (starting) return { state: "soon", at: null }
  }
  return next.getTime() - now.getTime() <= SOON_MS
    ? { state: "soon", at: null }
    : { state: "scheduled", at: next.toISOString() }
}

/** Without budget nothing is reviewed before Kaido looks at the model again. */
function notBefore(planned: ReviewProgress, look: Date | null): ReviewProgress {
  const early =
    planned.state === "soon" ||
    (planned.at !== null && look !== null && new Date(planned.at) < look)
  return look && early
    ? { state: "scheduled", at: look.toISOString() }
    : planned
}

/** Of these, the open ones that no session may read. */
async function unreadable(db: Db, ids: string[]): Promise<Set<string>> {
  const rows = await db.issue.findMany({
    where: { id: { in: ids }, status: { in: ["new", "open"] } },
    select: { id: true },
  })
  const open = rows.map(({ id }) => id)
  const may = await readable(db, open)
  return new Set(open.filter((id) => !may.has(id)))
}

/**
 * Reads once what holds for an organization, and answers for each of its
 * issues. Null: not new, its app is not chosen yet or archived, or it is a
 * failing main branch, which goes to a person. `ids`: those it is asked about.
 */
export async function reviewProgress(
  db: Db,
  orgId: string,
  now: Date,
  ids: string[],
): Promise<
  (issue: {
    id: string
    status: IssueStatus
    appUndecided: boolean
    mainBranch?: boolean
    app?: { archivedAt: Date | null }
  }) => ReviewProgress | null
> {
  const org = await db.organization.findUniqueOrThrow({ where: { id: orgId } })
  const runs = await db.reviewRun.findMany({
    where: aliveRuns(orgId, now),
    select: {
      trigger: true,
      pending: true,
      sessions: { select: { issueId: true, state: true } },
    },
  })
  const inHand = new Set(runs.flatMap((run) => run.pending))
  // Its session has yet to start.
  const inLine = new Set(
    runs.flatMap(({ sessions }) =>
      sessions.flatMap(({ issueId, state }) =>
        state === "queued" ? [issueId] : [],
      ),
    ),
  )
  const planned = await upcoming(
    db,
    org,
    now,
    runs.some((run) => run.trigger !== "single" && run.sessions.length === 0),
  )
  const other =
    org.triageBy === "api"
      ? notBefore(planned, await outOfBudgetUntil(db))
      : planned
  // What no session may read waits for the model.
  const away = org.triageBy === "sessions" ? await modelAway(db) : null
  const unread = away ? await unreadable(db, ids) : new Set<string>()
  const waits: ReviewProgress =
    away && !away.until
      ? { state: "off", at: null }
      : notBefore(planned, away?.until ?? null)
  return (issue) => {
    if (
      issue.status !== "new" ||
      issue.appUndecided ||
      issue.mainBranch ||
      issue.app?.archivedAt
    ) {
      return null
    }
    if (inLine.has(issue.id)) return { state: "soon", at: null }
    if (inHand.has(issue.id)) return { state: "running", at: null }
    return unread.has(issue.id) ? waits : other
  }
}
