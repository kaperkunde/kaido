import type { Db } from "@/lib/db"
import type { FixRun, Issue } from "@/lib/generated/prisma/client"
import { FINDING } from "@/lib/strings/findings"
import { ABANDON, WAIT } from "@/lib/strings/fix"

import { readSaid } from "./abandon"
import { oneLine } from "./claude-sessions"
import { MAX_ISSUE_WAIT_MS, nameOf, standingOf } from "./findings"
import { settle } from "./settle"
import { eventAt, move } from "./store"

/**
 * A run that waits for an issue its session filed, until that is solved and
 * live. It is `queued` with its session, holds no place, and asks nobody.
 * Where the wait ends without a solution, a person gets what it stopped with.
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

/** Whether the run's last wait was for an issue that has been solved. */
export function solvedFor(run: FixRun): boolean {
  if (run.waitUntil !== null) return false
  const over = eventAt(run, FINDING.over)
  const began = eventAt(run, FINDING.waits)
  return over !== null && began !== null && over >= began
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
    const found = await standingOf(db, run.waitingForIssueId!)
    if (found?.standing === "live") {
      await move(
        db,
        run,
        { waitingForIssueId: null },
        now,
        FINDING.over,
        FINDING.filedAs(await nameOf(db, found.issue, run.orgId)),
      )
      continue
    }
    const long =
      now.getTime() - (run.waitingSince ?? now).getTime() >= MAX_ISSUE_WAIT_MS
    if (found?.standing === "waiting" && !long) continue
    const why = found?.standing === "waiting" ? FINDING.tooLong : FINDING.closed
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
