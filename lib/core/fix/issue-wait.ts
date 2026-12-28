import type { Db } from "@/lib/db"
import type { FixRun, Issue } from "@/lib/generated/prisma/client"
import { FINDING } from "@/lib/strings/findings"
import { ABANDON, WAIT } from "@/lib/strings/fix"

import { readSaid } from "./abandon"
import { oneLine } from "./claude-sessions"
import {
  kaidoProblemsApp,
  MAX_ISSUE_WAIT_MS,
  MAX_ISSUE_WAITS,
  nameOf,
  standingOf,
} from "./findings"
import { settle } from "./settle"
import { eventAt, move } from "./store"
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
    },
    now,
    FINDING.waits,
    FINDING.waitsFor(await nameOf(db, issue, run.orgId)),
  )
}

/**
 * Whether issue `from` waits for issue `to`, by way of the runs for it. Only
 * waits for issues count: nobody waits for a run that waits (`wait.ts`).
 */
async function leadsTo(db: Db, from: string, to: string): Promise<boolean> {
  const seen = new Set<string>()
  let next = [from]
  while (next.length > 0) {
    if (next.includes(to)) return true
    for (const id of next) seen.add(id)
    const runs = await db.fixRun.findMany({
      where: { issueId: { in: next }, waitingForIssueId: { not: null } },
      select: { waitingForIssueId: true },
    })
    const found = await Promise.all(
      runs.map((run) => standingOf(db, run.waitingForIssueId!)),
    )
    next = found.flatMap((row) =>
      row && !seen.has(row.issue.id) ? [row.issue.id] : [],
    )
  }
  return false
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

/** Whether the run's last wait was for an issue that has been solved. */
export function solvedFor(run: FixRun): boolean {
  if (run.waitUntil !== null) return false
  const over = eventAt(run, FINDING.over)
  if (!over) return false
  const later = [FINDING.waits, FINDING.waitsNamed].some(
    (event) => (eventAt(run, event) ?? over) > over,
  )
  // Nor was the last one refused.
  return !later && (eventAt(run, WAIT.refused) ?? over) <= over
}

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
