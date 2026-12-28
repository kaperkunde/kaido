import type { Db } from "@/lib/db"
import type { FixRun, Issue } from "@/lib/generated/prisma/client"
import { FINDING } from "@/lib/strings/findings"
import { ABANDON, WAIT, WAIT_PULL } from "@/lib/strings/fix"
import { PCP } from "@/lib/strings/pcp"

import { readSaid } from "./abandon"
import { oneLine } from "./claude-sessions"
import {
  kaidoProblemsApp,
  leadsTo,
  MAX_ISSUE_WAIT_MS,
  MAX_ISSUE_WAITS,
  nameOf,
  standingOf,
} from "./findings"
import { settle } from "./settle"
import { move, timelineOf } from "./store"
import type { IssueWait } from "./wait"

/**
 * A run that waits for an issue until that is solved and live. It is `queued`
 * with its session, holds no place, and asks nobody. Its session filed the
 * issue, or named one there was. Where the wait ends without a solution, a
 * person gets what it stopped with; one that only named an issue has asked
 * nothing, so it goes on without.
 */

/** The run stops for `issue`. `run` holds what was pushed so far. */
export async function waitForIssue(
  db: Db,
  run: FixRun,
  issue: Issue,
  stopped: { note: string; saidAt: Date | null; branch: string | null },
  now: Date,
  /** Why, where a person had it wait. */
  because?: string,
): Promise<FixRun | null> {
  return move(
    db,
    run,
    {
      state: "queued",
      waitingForIssueId: issue.id,
      // No wait for another fix: `afterWait` finds nothing to look at.
      waitUntil: null,
      waitNote: stopped.note,
      waitingSince: now,
      abandonSaidAt: stopped.saidAt,
      branch: stopped.branch,
      blockedOn: null,
      error: null,
      abandonReason: null,
      outcome: null,
      finishedAt: null,
    },
    now,
    FINDING.waits,
    [because, FINDING.waitsFor(await nameOf(db, issue, run.orgId))]
      .filter(Boolean)
      .join(". "),
  )
}

/** The issue a session named, or null when its run may not wait for it. */
async function issueNamed(
  db: Db,
  run: FixRun,
  { issueNumber: number, kaido }: IssueWait,
): Promise<Issue | null> {
  const filed = await db.fixerFinding.findMany({
    where: { fixRunId: run.id, waitedAt: { not: null } },
    select: { issueId: true },
  })
  const before = [...filed.map((row) => row.issueId), ...run.waitedForIssues]
  if (before.length >= MAX_ISSUE_WAITS) return null
  const appId = kaido ? await kaidoProblemsApp(db) : null
  if (kaido && !appId) return null
  const named = await db.issue.findFirst({
    where: appId
      ? // Another organization is not told of a confidential one.
        { appId, number, OR: [{ orgId: run.orgId }, { confidential: false }] }
      : { orgId: run.orgId, number },
    select: { id: true },
  })
  const issue = named && (await standingOf(db, named.id))?.issue
  if (!issue || before.includes(issue.id)) return null
  // Its own issue, or one that waits for it: that would never end.
  return (await leadsTo(db, issue.id, run.issueId)) ? null : issue
}

/**
 * The run stops for the issue its session named. One that is over already is
 * ended by the next `endIssueWaits`. False: it may not wait for it.
 */
export async function waitForNamed(
  db: Db,
  run: FixRun,
  wait: IssueWait,
  now: Date,
): Promise<boolean> {
  const issue = await issueNamed(db, run, wait)
  if (!issue) return false
  await move(
    db,
    run,
    {
      state: "queued",
      waitingForIssueId: issue.id,
      waitedForIssues: [...run.waitedForIssues, issue.id],
      waitUntil: null,
      waitNote: wait.note,
      waitingSince: now,
      blockedOn: null,
      error: null,
    },
    now,
    FINDING.waitsNamed,
    FINDING.waitsFor(await nameOf(db, issue, run.orgId)),
  )
  return true
}

const WAIT_EVENTS: string[] = [
  FINDING.waits,
  FINDING.waitsNamed,
  FINDING.over,
  WAIT_PULL.over,
  PCP.waits,
  PCP.over,
  // Of a wait that is not possible.
  WAIT.refused,
]

/** The newest event of the run's waits for an issue, a pull request or a tool. */
export function lastWaitEvent(run: FixRun): string | null {
  // That one was for another fix.
  if (run.waitUntil !== null) return null
  const last = timelineOf(run).findLast(
    ({ event }) =>
      WAIT_EVENTS.includes(event) ||
      event === WAIT_PULL.waits(run.waitedForPulls.at(-1) ?? 0),
  )
  return last?.event ?? null
}

/** Whether the run's last wait was for an issue that has been solved. */
export const solvedFor = (run: FixRun): boolean =>
  lastWaitEvent(run) === FINDING.over

/** Ends the waits in a repository that are over. */
export async function endIssueWaits(
  db: Db,
  repoId: string,
  now: Date,
): Promise<void> {
  const runs = await db.fixRun.findMany({
    where: { repoId, state: "queued", waitingForIssueId: { not: null } },
    orderBy: [{ createdAt: "asc" }, { number: "asc" }],
    include: { issue: { select: { status: true } } },
  })
  for (const { issue, ...run } of runs) {
    if (issue.status === "closed") {
      // One with a pull request goes on: `resume` leaves that to a person.
      const ended = await move(
        db,
        run,
        {
          waitingForIssueId: null,
          ...(run.prNumber
            ? {}
            : { state: "cancelled", outcome: WAIT.issueClosed }),
        },
        now,
        run.prNumber ? WAIT.over : "Cancelled",
        WAIT.issueClosed,
      )
      if (ended && !run.prNumber) await settle(db, ended)
      continue
    }
    const named = run.waitedForIssues.includes(run.waitingForIssueId!)
    const found = await standingOf(db, run.waitingForIssueId!)
    if (found?.standing === "live") {
      await move(
        db,
        run,
        { waitingForIssueId: null },
        now,
        FINDING.over,
        FINDING[named ? "isLive" : "filedAs"](
          await nameOf(db, found.issue, run.orgId),
        ),
      )
      continue
    }
    const long =
      now.getTime() - (run.waitingSince ?? now).getTime() >= MAX_ISSUE_WAIT_MS
    if (found?.standing === "waiting" && !long) continue
    const why = found?.standing === "waiting" ? FINDING.tooLong : FINDING.closed
    if (named) {
      await move(
        db,
        run,
        { waitingForIssueId: null },
        now,
        WAIT.over,
        `${why} ${FINDING.goesOn}`,
      )
      continue
    }
    const { draft, note } = readSaid(run.waitNote)
    const asks = await move(
      db,
      run,
      {
        state: "paused",
        waitingForIssueId: null,
        waitingSince: null,
        waitNote: null,
        abandonReason: "needs_person",
        abandonNote: run.waitNote,
        outcome: ABANDON.waiting,
      },
      now,
      ABANDON.asked,
      oneLine(`${why} ${draft.question ?? note ?? ""}`, 300),
    )
    if (asks) await settle(db, asks)
  }
}
