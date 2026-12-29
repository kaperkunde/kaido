import { endSilence } from "@/lib/core/chat/talk"
import { IN_USE, LIVE } from "@/lib/core/apps/live"
import { runJobs } from "@/lib/core/runner"
import type { Db } from "@/lib/db"
import { forgeActivity, forgeNames, forgeStateLines } from "@/lib/strings/forge"

import { forgeFor } from "./adapters"
import { queuePendingImports } from "./import"
import { syncIssueToForge } from "./outlet"
import { sendPosts } from "./post"
import { queueRouting } from "./route"
import { syncRepo } from "./sync"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** How stale a repository may get before it is read. */
const POLL_MS = { webhook: 15 * MINUTE, other: 2 * MINUTE, error: 5 * MINUTE }
const PER_TICK = 10

/** Kaido closed an issue that has a copy on the forge: close that too. */
async function closeCopies(db: Db, now: Date): Promise<number> {
  const since = new Date(now.getTime() - DAY)
  const issues = await db.issue.findMany({
    where: {
      status: "closed",
      closedAt: { gte: since },
      forgeRepoId: { not: null },
      forgeNumber: { not: null },
    },
    include: {
      forgeRepo: { select: { connection: { select: { provider: true } } } },
      activity: {
        where: {
          type: "status",
          body: {
            in: [...forgeStateLines.closed, ...forgeStateLines.closedByKaido],
          },
          createdAt: { gte: since },
        },
      },
    },
  })
  const open = issues.filter(
    (issue) =>
      !issue.activity.some((entry) => entry.createdAt >= issue.closedAt!),
  )
  let closed = 0
  for (const issue of open.slice(0, PER_TICK)) {
    const found = await forgeFor(db, issue.forgeRepoId!)
    if (!found.ok) continue
    const result = await found.forge.closeIssue(found.repo, issue.forgeNumber!)
    // Gone from the forge: nothing left to close.
    if (!result.ok && result.code !== "NOT_FOUND") continue
    await db.activityEntry.create({
      data: {
        issueId: issue.id,
        type: "status",
        body: forgeActivity.closedByKaido(
          forgeNames[issue.forgeRepo!.connection.provider],
        ),
        createdAt: now,
      },
    })
    closed++
  }
  return closed
}

/** Apps that push every issue: once it is reviewed it has words to show. */
async function pushNew(db: Db, now: Date): Promise<number> {
  const issues = await db.issue.findMany({
    where: {
      app: { ...LIVE, pushIssuesToForge: true, repos: { some: {} } },
      // It names a repository, maybe a private one, and is there already.
      mainBranch: false,
      // It names a service of the team, maybe a private one.
      outage: false,
      confidential: false,
      status: { notIn: ["new", "closed"] },
      forgeNumber: null,
      forgeUrl: null,
      lastReviewedAt: { not: null },
      createdAt: { gte: new Date(now.getTime() - 7 * DAY) },
    },
    orderBy: { createdAt: "asc" },
    take: PER_TICK,
  })
  let pushed = 0
  for (const issue of issues) {
    const result = await syncIssueToForge(db, issue.id)
    if (result.ok && result.url) pushed++
  }
  return pushed
}

async function poll(db: Db, now: Date): Promise<number> {
  const repos = await db.repo.findMany({
    where: IN_USE,
    include: { connection: { select: { provider: true } } },
    orderBy: { syncedAt: { sort: "asc", nulls: "first" } },
  })
  const due = repos.filter((repo) => {
    // A failing repository waits since its last attempt.
    if (repo.syncState === "error") {
      return now.getTime() - repo.updatedAt.getTime() >= POLL_MS.error
    }
    if (!repo.syncedAt) return true
    const wait = repo.syncState === "webhook" ? POLL_MS.webhook : POLL_MS.other
    return now.getTime() - repo.syncedAt.getTime() >= wait
  })
  for (const repo of due.slice(0, PER_TICK)) await syncRepo(db, repo, now)
  return Math.min(due.length, PER_TICK)
}

/**
 * Asks again for every import not done and every issue still waiting for its
 * app: a job may be lost. Then works them.
 */
async function runPending(db: Db, now: Date): Promise<number> {
  const imports = await queuePendingImports(db, now)
  const issues = await db.issue.findMany({
    where: { appRouting: true },
    select: { id: true },
  })
  for (const { id } of issues) await queueRouting(db, id)
  if (imports + issues.length > 0) await runJobs(db, now)
  return imports + issues.length
}

/** Once a minute: close and push what is due, poll, then work what waits. */
export async function tick(db: Db, now: Date): Promise<string> {
  await db.forgeDelivery.deleteMany({
    where: { receivedAt: { lt: new Date(now.getTime() - 7 * DAY) } },
  })
  await db.forgeSetupState.deleteMany({ where: { expiresAt: { lt: now } } })

  // Closing first, so the poll does not read a copy as reopened.
  const closed = await closeCopies(db, now)
  const pushed = await pushNew(db, now)
  const read = await poll(db, now)
  const said = await sendPosts(db, now)
  await endSilence(db, now)
  const worked = await runPending(db, now)
  return closed + pushed + read + worked + said === 0
    ? "idle"
    : `closed ${closed}, pushed ${pushed}, polled ${read}, commented ${said}, jobs ${worked}`
}
