import { forgeFor } from "@/lib/core/forge"
import type { Db } from "@/lib/db"
import type { PullRequestSnapshot } from "@/lib/generated/prisma/client"
import { PULLS } from "@/lib/strings/pulls"

import { storedPulls, toStored } from "./snapshot"

/**
 * Reads each connected repository's open pull requests into its snapshot. The
 * screens only read snapshots, so a slow or refusing forge never slows them.
 */

const MINUTE = 60_000
/** How old a snapshot may get. A webhook makes it old at once. */
const FRESH_MS = 5 * MINUTE
/** While checks run or the forge is still looking for conflicts. */
const UNSETTLED_MS = 2 * MINUTE
/** After a failure, webhook or not: a refusing forge is left alone. */
const ERROR_MS = 10 * MINUTE
const PER_TICK = 24
const AT_ONCE = 4

export async function markPullsStale(
  db: Db,
  repoId: string,
  now: Date,
): Promise<void> {
  await db.pullRequestSnapshot.updateMany({
    where: { repoId },
    data: { staleAt: now },
  })
}

function isDue(row: PullRequestSnapshot | null, now: Date): boolean {
  if (!row?.triedAt) return true
  const age = now.getTime() - row.triedAt.getTime()
  if (row.error) return age >= ERROR_MS
  if (row.staleAt && row.staleAt > row.triedAt) return true
  const unsettled = storedPulls(row.items).some(
    (pull) =>
      pull.checks === "running" || (!pull.draft && pull.conflicts === null),
  )
  return age >= (unsettled ? UNSETTLED_MS : FRESH_MS)
}

/** Takes the read for this pass, so two passes do not both ask the forge. */
async function claim(
  db: Db,
  repoId: string,
  seen: PullRequestSnapshot | null,
  now: Date,
): Promise<boolean> {
  await db.pullRequestSnapshot.createMany({
    data: { repoId },
    skipDuplicates: true,
  })
  const taken = await db.pullRequestSnapshot.updateMany({
    where: { repoId, triedAt: seen?.triedAt ?? null },
    data: { triedAt: now },
  })
  return taken.count === 1
}

async function readRepo(db: Db, repoId: string, now: Date): Promise<void> {
  const save = (data: {
    items?: object[]
    readAt?: Date
    truncated?: boolean
    error: string | null
  }) => db.pullRequestSnapshot.updateMany({ where: { repoId }, data })
  try {
    const found = await forgeFor(db, repoId)
    const listed = found.ok
      ? await found.forge.listOpenPullRequests(found.repo)
      : found
    if (!listed.ok) {
      await save({ error: listed.message })
      return
    }
    await save({
      items: listed.pullRequests.map(toStored),
      readAt: now,
      truncated: listed.truncated,
      error: null,
    })
  } catch (error) {
    // Only the class of error: a message may carry a title.
    console.error(
      "[pulls] read failed",
      error instanceof Error ? error.name : "error",
    )
    await save({ error: PULLS.unreadable })
  }
}

/** Once a minute: reads what is due, the longest waiting first. */
export async function tick(db: Db, now: Date): Promise<string> {
  const repos = await db.repo.findMany({
    select: { id: true, pullRequestSnapshot: true },
  })
  const tried = (repo: (typeof repos)[number]) =>
    repo.pullRequestSnapshot?.triedAt?.getTime() ?? 0
  const due = repos
    .filter((repo) => isDue(repo.pullRequestSnapshot, now))
    .sort((a, b) => tried(a) - tried(b))
    .slice(0, PER_TICK)
  let read = 0
  const worker = async () => {
    for (let repo = due.shift(); repo; repo = due.shift()) {
      if (!(await claim(db, repo.id, repo.pullRequestSnapshot, now))) continue
      await readRepo(db, repo.id, now)
      read++
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, worker))
  return read === 0 ? "idle" : `read ${read}`
}
