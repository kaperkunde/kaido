import { advancePull } from "@/lib/core/pulls/run"
import { PULL_BUSY, PULL_WAITING } from "@/lib/core/pulls/store"
import type { Db } from "@/lib/db"

import { fixerStatus } from "./connection"
import { forgeFor } from "@/lib/core/forge"
import { runJobs } from "@/lib/core/runner"
import { pullRequestMerged } from "./hooks"
import { wakeRepo } from "./queue"
import { endPaused, settle } from "./settle"
import { BUSY_STATES } from "./states"
import { move } from "./store"
import { endIdlePause } from "./usage"

const PR_EVERY_MS = 10 * 60_000
const STATUS_EVERY_MS = 10 * 60_000

/** For a webhook that never came: was an open pull request merged or closed? */
async function watchPullRequests(db: Db, now: Date): Promise<void> {
  const runs = await db.fixRun.findMany({
    where: {
      state: "pr_open",
      updatedAt: { lte: new Date(now.getTime() - PR_EVERY_MS) },
    },
    orderBy: { updatedAt: "asc" },
    take: 20,
  })
  for (const run of runs) {
    const linked = await forgeFor(db, run.repoId)
    const found =
      linked.ok && run.branch
        ? await linked.forge.findPullRequest(linked.repo, run.branch)
        : null
    const pr = found?.ok ? found.pullRequest : null
    if (pr && pr.number === run.prNumber && pr.merged) {
      await pullRequestMerged(db, { repoId: run.repoId, prNumber: pr.number })
    } else if (pr && pr.number === run.prNumber && pr.state === "closed") {
      const closed = await move(
        db,
        run,
        { state: "cancelled", outcome: "Closed without merging" },
        now,
        "Pull request closed",
        "It was not merged",
      )
      if (closed) await settle(db, closed)
    } else {
      // Looked at: not again for a while.
      await move(db, run, {}, now)
    }
  }
}

/** Pull request runs that wait for the forge: they hold no repository. */
async function watchPullChecks(db: Db, now: Date): Promise<void> {
  const runs = await db.pullRun.findMany({
    where: { state: { in: PULL_WAITING } },
    orderBy: { updatedAt: "asc" },
    take: 20,
  })
  for (const run of runs) {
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
    where: { state: { in: ["queued", ...BUSY_STATES] } },
    distinct: ["repoId"],
    select: { repoId: true },
  })
  const pulls = await db.pullRun.findMany({
    where: { state: { in: ["queued", ...PULL_BUSY] } },
    distinct: ["repoId"],
    select: { repoId: true },
  })
  const waiting = [...new Set([...fixes, ...pulls].map((row) => row.repoId))]
  for (const repoId of waiting) await wakeRepo(db, repoId, "tick")
  // Closed or moved on without an answer, by whatever way.
  await endPaused(
    db,
    { issue: { status: { notIn: ["waiting_review", "fix_running"] } } },
    now,
  )
  await runJobs(db, now)
  await endIdlePause(db, now)
  await watchPullRequests(db, now)
  await watchPullChecks(db, now)
  await fixerStatus(db, now, STATUS_EVERY_MS)
  return waiting.length === 0 ? "idle" : `${waiting.length} repositories`
}
