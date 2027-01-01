import { askingOnce } from "@/lib/core/repos/npm"
import type { Db } from "@/lib/db"
import type { FixRun, Issue } from "@/lib/generated/prisma/client"
import { ACCESS } from "@/lib/strings/access"
import { FINDING, RELEASE } from "@/lib/strings/findings"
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
import { releaseFor, type Released } from "./release"
import { settle } from "./settle"
import { move, timelineOf } from "./store"
import type { IssueWait } from "./wait"

/**
 * A run that waits for an issue until that is solved and live. It is `queued`
 * with its session, holds no place, and asks nobody. Its session filed the
 * issue, or named one there was. Where the wait ends without a solution, a
 * person gets what it stopped with; one that only named an issue has asked
 * nothing, so it goes on without.
 *
 * Where the issue is merged and open only for a step that a person does, the
 * run goes on too and is told so. Waiting for that issue once more, it waits for
 * the step.
 */

const needs = (name: string | null | undefined) => ({
  waitPackage: name ?? null,
  releaseSince: null,
  releaseRepoId: null,
})

/** The run stops for `issue`. `run` holds what was pushed so far. */
export async function waitForIssue(
  db: Db,
  run: FixRun,
  issue: Issue,
  stopped: {
    note: string
    saidAt: Date | null
    branch: string | null
    /** It needs a new version of this one too (`release.ts`). */
    package?: string | null
  },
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
      ...needs(stopped.package),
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
  { issueNumber: number, kaido, package: name }: IssueWait,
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
  const found = named && (await standingOf(db, named.id))
  if (!found) return null
  const { issue, standing } = found
  // Again only for its release, which the first wait knew nothing of, or for the
  // next version where the one that came out lacks the change. Or for the step
  // that is left there.
  const again =
    (name !== null &&
      (run.waitPackage === null || releasedFor(run)?.package === name)) ||
    (standing === "merged" && solvedIssue(run) === (await waitName(db, issue)))
  if (before.includes(issue.id) && !again) return null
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
      ...needs(wait.package),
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
  ACCESS.waits,
  ACCESS.over,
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

/** The version that ended the run's last wait, where it waited for one. */
export const releasedFor = (run: FixRun): Released | null =>
  timelineOf(run).findLast(({ event }) => event === FINDING.over)?.release ??
  null

/** The issue that ended the run's last wait, as its session would name it. */
export const solvedIssue = (run: FixRun): string | null =>
  timelineOf(run).findLast(({ event }) => event === FINDING.over)?.solved ??
  null

/** Whether only a step by hand was left of that issue. */
export const stepLeft = (run: FixRun): boolean =>
  timelineOf(run).findLast(({ event }) => event === FINDING.over)?.step === true

/**
 * Whether a run needs the step that is left of a merged issue: it waits again
 * after it was told of it, or a person has it wait and knew.
 */
async function needsStep(
  db: Db,
  run: FixRun,
  issue: Issue,
  since: Date,
): Promise<boolean> {
  if (stepLeft(run) && solvedIssue(run) === (await waitName(db, issue))) {
    return true
  }
  const held = await db.verdict.findFirst({
    where: { issueId: run.issueId, state: { not: "replaced" } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { waitsForId: true, createdAt: true },
  })
  return held?.waitsForId === issue.id && held.createdAt > since
}

/** As `waitRules` has a session write it. */
const waitName = async (db: Db, issue: Issue): Promise<string> =>
  issue.appId === (await kaidoProblemsApp(db))
    ? `kaido ${issue.number}`
    : `${issue.number}`

/**
 * The issue whose fix comes before a fix for this one: that asked for this
 * change in another repository, and goes on without it. The two are made one
 * after the other, so that the second builds on what the first really did. A
 * person who says fix once more has it start at once.
 */
export async function comesAfter(
  db: Db,
  issueId: string,
): Promise<Issue | null> {
  const rows = await db.fixerFinding.findMany({
    where: {
      issueId,
      repository: { not: null },
      aside: false,
      // That one cannot go on without this change.
      wait: false,
      fixRun: { state: { notIn: ["failed", "cancelled", "abandoned"] } },
    },
    orderBy: { createdAt: "asc" },
    select: { fixRun: { select: { issueId: true } } },
  })
  for (const { fixRun } of rows) {
    const found = await standingOf(db, fixRun!.issueId)
    if (
      found?.standing === "waiting" &&
      !(await leadsTo(db, found.issue.id, issueId))
    ) {
      return found.issue
    }
  }
  return null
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
  const ask = askingOnce()
  for (const { issue, ...row } of runs) {
    let run: FixRun = row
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
    const step =
      found?.standing === "merged" &&
      // The registry says when that one is there.
      (run.waitPackage !== null ||
        !(await needsStep(db, run, found.issue, found.since!)))
    const release =
      found && (found.standing === "live" || step)
        ? await releaseFor(db, run, found.issue, now, ask)
        : null
    if (release) run = release.run
    // Opened again: what is merged next counts.
    else if (found?.standing === "waiting" && run.releaseSince) {
      run =
        (await move(
          db,
          run,
          { releaseSince: null, releaseRepoId: null },
          now,
        )) ?? run
    }
    const out = release?.found
    if (found && out) {
      await move(
        db,
        run,
        { waitingForIssueId: null },
        now,
        FINDING.over,
        out === "none"
          ? FINDING[step ? "isMerged" : named ? "isLive" : "filedAs"](
              await nameOf(db, found.issue, run.orgId),
            )
          : RELEASE.isOut(out.package, out.version),
        out === "none"
          ? {
              solved: await waitName(db, found.issue),
              ...(step ? { step: true as const } : {}),
            }
          : { release: out },
      )
      continue
    }
    const long =
      now.getTime() - (run.waitingSince ?? now).getTime() >= MAX_ISSUE_WAIT_MS
    if (found && found.standing !== "closed" && !long) continue
    const why = release
      ? RELEASE.tooLong(run.waitPackage!)
      : found && found.standing !== "closed"
        ? FINDING.tooLong
        : FINDING.closed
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
