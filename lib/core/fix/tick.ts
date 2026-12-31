import { passBatches } from "@/lib/core/batches/run"
import { withdrawCancelled } from "@/lib/core/pcp/calls"
import { solveConflicts } from "@/lib/core/pulls/conflicts"
import { fixUpdates } from "@/lib/core/pulls/updates"
import { advancePull, endPullWaits } from "@/lib/core/pulls/run"
import { PULL_BUSY, PULL_WAITING, restsUntil } from "@/lib/core/pulls/store"
import { takeUpStopped } from "@/lib/core/pulls/take-up"
import { TRIAGE_ACTIVE } from "@/lib/core/review/session-queue"
import type { Db } from "@/lib/db"

import { resumeHeld } from "./comments"
import { fixerStatus } from "./connection"
import { forgeFor } from "@/lib/core/forge"
import { runJobs } from "@/lib/core/runner"
import { pullRequestMerged } from "./hooks"
import { endLeftSessions } from "./left-session"
import { LOOK_EVERY_MS } from "./outside"
import { wakeRepo } from "./queue"
import { repairIssues } from "./repair"
import { endPaused, settle } from "./settle"
import { lateChecks, checksOfWaiting } from "./machine"
import { BUSY_STATES, CLOSED_UNMERGED } from "./states"
import { move } from "./store"
import { endIdlePause } from "./usage"

const PR_EVERY_MS = 10 * 60_000
const STATUS_EVERY_MS = 10 * 60_000

/**
 * Was an open pull request merged or closed? For a webhook that never came, and
 * for one with a person, whose session is kept until then.
 */
async function watchPullRequests(db: Db, now: Date): Promise<void> {
  const runs = await db.fixRun.findMany({
    where: {
      state: { in: ["pr_open", "pr_for_human"] },
      prNumber: { not: null },
      updatedAt: { lte: new Date(now.getTime() - PR_EVERY_MS) },
    },
    orderBy: [{ updatedAt: "asc" }, { number: "asc" }],
    take: 20,
  })
  for (const run of runs) {
    const linked = await forgeFor(db, run.repoId)
    // By its number: a branch can have a second one, into another branch.
    const prNumber = run.prNumber!
    const found = linked.ok
      ? await linked.forge.getPullRequest(linked.repo, prNumber)
      : null
    const pr = found?.ok ? found.pullRequest : null
    if (pr?.merged) {
      await pullRequestMerged(db, { repoId: run.repoId, prNumber })
    } else if (pr?.state === "closed") {
      const closed = await move(
        db,
        run,
        { state: "cancelled", outcome: CLOSED_UNMERGED },
        now,
        "Pull request closed",
        "It was not merged",
      )
      if (closed) await settle(db, closed)
    } else if (
      !pr ||
      !(
        (await lateChecks(db, run, now)) ||
        (await checksOfWaiting(db, run, now))
      )
    ) {
      // Looked at: not again for a while.
      await move(db, run, {}, now)
    }
  }
}

/** Pull request runs that wait for the forge: they hold no repository. */
async function watchPullChecks(db: Db, now: Date): Promise<void> {
  const runs = await db.pullRun.findMany({
    where: {
      state: { in: PULL_WAITING },
      OR: [
        { blockedOn: null, outsideAt: null },
        {
          blockedOn: null,
          updatedAt: { lte: new Date(now.getTime() - LOOK_EVERY_MS) },
        },
        // Waits for a person, who may have solved it elsewhere.
        { updatedAt: { lte: new Date(now.getTime() - PR_EVERY_MS) } },
      ],
    },
    orderBy: { updatedAt: "asc" },
  })
  // One whose update has to get older is looked at now and then.
  const due = runs.filter(
    (run) => !restsUntil(run, now) || +now - +run.updatedAt >= PR_EVERY_MS,
  )
  for (const run of due.slice(0, 20)) {
    try {
      await advancePull(db, run, now)
    } catch (error) {
      console.error(
        "[pulls] run failed",
        error instanceof Error ? error.name : "error",
      )
    }
  }
}

/** Once a minute: move fix runs along. */
export async function tick(db: Db, now: Date): Promise<string> {
  const fixes = await db.fixRun.findMany({
    where: { state: { in: ["queued", ...BUSY_STATES, "waiting_outside"] } },
    distinct: ["repoId"],
    select: { repoId: true },
  })
  const pulls = await db.pullRun.findMany({
    where: { state: { in: ["queued", ...PULL_BUSY] } },
    distinct: ["repoId"],
    select: { repoId: true },
  })
  const triages = await db.triageSession.findMany({
    where: { state: { in: TRIAGE_ACTIVE } },
    distinct: ["repoId"],
    select: { repoId: true },
  })
  const waiting = [
    ...new Set([...fixes, ...pulls, ...triages].map((row) => row.repoId)),
  ]
  for (const repoId of waiting) await wakeRepo(db, repoId, "tick")
  // Closed or moved on without an answer, by whatever way.
  await endPaused(
    db,
    {
      issue: {
        OR: [
          { status: "closed" },
          // The fixer goes on with what it asked for: `repairIssues`.
          {
            status: { in: ["new", "open", "waiting_reporter"] },
            fixerSince: null,
          },
        ],
      },
    },
    now,
  )
  await repairIssues(db, now)
  await resumeHeld(db, now)
  await runJobs(db, now)
  await endIdlePause(db, now)
  await endLeftSessions(db, now)
  await watchPullRequests(db, now)
  await watchPullChecks(db, now)
  await takeUpStopped(db, now)
  await solveConflicts(db, now)
  await fixUpdates(db, now)
  await passBatches(db, now)
  await withdrawCancelled(db)
  await endPullWaits(db, now)
  await fixerStatus(db, now, STATUS_EVERY_MS)
  return waiting.length === 0 ? "idle" : `${waiting.length} repositories`
}
