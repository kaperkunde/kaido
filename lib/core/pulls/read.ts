import type { ForgeAdapter, RepoName } from "@/lib/core/contracts/forge"
import { ownListed } from "@/lib/core/batches/line"
import { forgeFor } from "@/lib/core/forge"
import { grantIsDue, refreshGrant } from "@/lib/core/forge/grant"
import type { Db } from "@/lib/db"
import type { Prisma, PullRequestSnapshot } from "@/lib/generated/prisma/client"
import { PULLS } from "@/lib/strings/pulls"

import { ciFiles, isWorkflowFile } from "./block"
import { databaseMoves } from "./database"
import {
  overtakenBranches,
  readMain,
  settleInMain,
  takeBackOpened,
} from "./in-main"
import { onlyReleases } from "./release"
import { clean, storedPulls, toStored, type StoredPull } from "./snapshot"
import { bumpsOf } from "./update"

/**
 * Reads each connected repository's open pull requests into its snapshot. The
 * screens only read snapshots, so a slow or refusing forge never slows them.
 */

const MINUTE = 60_000
/** How old a snapshot may get. A webhook makes it old at once. */
const FRESH_MS = 5 * MINUTE
/** While checks run or the forge is looking for conflicts: at every pass. */
const UNSETTLED_MS = 50_000
/** After a failure, webhook or not: a refusing forge is left alone. */
const ERROR_MS = 10 * MINUTE
const PER_TICK = 24
const AT_ONCE = 4
/** Deliveries come in bursts, and the forge adds the checks up after them. */
const SOON_MS = 2000
/** How long one that Kaido merged or closed stays in the list, as that. */
const DONE_MS = 10 * MINUTE
/** Diffs read in one go, each a request. The next read does the rest. */
const DIFFS_AT_ONCE = 30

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

/**
 * Those the forge no longer lists because a press of Merge got them in, or
 * because Kaido closed them by itself.
 */
async function justDone(
  db: Db,
  repoId: string,
  open: StoredPull[],
  now: Date,
): Promise<StoredPull[]> {
  const done = await db.pullRun.findMany({
    where: {
      repoId,
      state: { in: ["merged", "closed"] },
      finishedAt: { gt: new Date(now.getTime() - DONE_MS) },
    },
    select: { prNumber: true, state: true },
  })
  if (done.length === 0) return []
  const numbers = new Map(done.map((run) => [run.prNumber, run.state]))
  for (const pull of open) numbers.delete(pull.number)
  const before = await db.pullRequestSnapshot.findUnique({ where: { repoId } })
  return storedPulls(before?.items).flatMap((pull) => {
    const state = numbers.get(pull.number)
    return state ? [{ ...pull, closed: state === "closed" }] : []
  })
}

/** As many of the files that run the checks as a card names. */
const FILES_MAX = 20
/** As many of all its files as are compared with those of others (./turns). */
const COMPARED_MAX = 300

/**
 * Which files they change, which versions they write, and which of them move a
 * database, change what runs the checks or only release, from their diffs. A diff is read once for each
 * head commit. A merge looks again, so one that is not read yet is only shown
 * without the warning.
 */
async function withDiffs(
  db: Db,
  repoId: string,
  { forge, repo }: { forge: ForgeAdapter; repo: RepoName },
  pulls: StoredPull[],
): Promise<StoredPull[]> {
  const row = await db.pullRequestSnapshot.findUnique({ where: { repoId } })
  const stored = new Map(
    storedPulls(row?.items).map((pull) => [pull.number, pull]),
  )
  let left = DIFFS_AT_ONCE
  const out: StoredPull[] = []
  for (const pull of pulls) {
    const before = stored.get(pull.number)
    const same = before?.headSha === pull.headSha && before.base === pull.base
    let { databases, ciFiles: ci, bumps, releases } = same ? before : pull
    // Until they are read again, those of its last commit tell enough.
    let files = before?.files ?? null
    const known = same && databases && ci && files && bumps && releases !== null
    if (!known && !pull.draft && left > 0) {
      left--
      const read = await forge.readPullFiles(repo, pull.number)
      if (read.ok) {
        databases = databaseMoves(read.files)
        // Those that need a permission first: the list is cut.
        ci = ciFiles(read.files)
          .sort((a, b) => +isWorkflowFile(b) - +isWorkflowFile(a))
          .slice(0, FILES_MAX)
          .map((file) => clean(file, 300))
        files = [
          ...new Set(
            read.files.flatMap(({ path, from }) =>
              from ? [from, path] : [path],
            ),
          ),
        ]
          .slice(0, COMPARED_MAX)
          .map((file) => clean(file, 300))
        bumps = bumpsOf(read.files).map((line) => clean(line, 300))
        releases = onlyReleases(read.files)
      }
      // A forge that refuses is not asked for the others too.
      else left = 0
    }
    out.push({ ...pull, databases, ciFiles: ci, files, bumps, releases })
  }
  return out
}

/** A description that could not be read this time stays as it was. */
function withDescriptions(
  pulls: StoredPull[],
  before: StoredPull[],
): StoredPull[] {
  const known = new Map(before.map((pull) => [pull.number, pull.description]))
  return pulls.map((pull) =>
    pull.draft && pull.description === null
      ? { ...pull, description: known.get(pull.number) ?? null }
      : pull,
  )
}

/**
 * Since when each has its head and its conflicts. While the forge looks for
 * those again, they count as still there.
 */
function withSince(
  pulls: StoredPull[],
  before: StoredPull[],
  now: Date,
): StoredPull[] {
  return pulls.map((pull) => {
    const same = before.find(
      ({ number, headSha }) =>
        number === pull.number && headSha === pull.headSha,
    )
    const since =
      same?.conflictsSince ?? (pull.conflicts ? now.toISOString() : null)
    return {
      ...pull,
      conflictsSince: pull.conflicts === false ? null : since,
      headSince: same?.headSince ?? now.toISOString(),
    }
  })
}

async function readRepo(db: Db, repoId: string, now: Date): Promise<void> {
  const save = (data: {
    items?: object[]
    mainBranch?: string | null
    overtaken?: string[]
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
    const repo = await db.repo.findUniqueOrThrow({
      where: { id: repoId },
      include: { connection: true, pullRequestSnapshot: true },
    })
    const before = repo.pullRequestSnapshot
    const known = storedPulls(before?.items)
    let items = withSince(
      withDescriptions(
        listed.pullRequests.map((pull) => toStored(ownListed(repo, pull))),
        known,
      ),
      known,
      now,
    )
    let overtaken: string[] = []
    if (found.ok) {
      await takeBackOpened(db, repoId, found, items, now)
      const main = await readMain(found, repo, listed.defaultBranch, items)
      items = await settleInMain(db, repo, found, { items, main, before }, now)
      overtaken = await overtakenBranches(found, repo, main, before)
      items = await withDiffs(db, repoId, found, items)
    }
    await save({
      items: [...items, ...(await justDone(db, repoId, items, now))],
      readAt: now,
      truncated: listed.truncated,
      mainBranch: listed.defaultBranch,
      overtaken,
      error: null,
    })
    const { connection } = repo
    const wanted = items.some((pull) => pull.ciFiles?.some(isWorkflowFile))
    // One that fails is asked again later: the list does not depend on it.
    if (grantIsDue(connection, wanted, now)) {
      await refreshGrant(db, connection.id, now)
    }
  } catch (error) {
    // Only the class of error: a message may carry a title.
    console.error(
      "[pulls] read failed",
      error instanceof Error ? error.name : "error",
    )
    await save({ error: PULLS.unreadable })
  }
}

let soon: Promise<unknown> | null = null

/** After a delivery: reads what it made old, without waiting for the minute. */
export function readStaleSoon(db: Db, wait = SOON_MS): Promise<unknown> {
  soon ??= new Promise((resolve) => setTimeout(resolve, wait)).then(() => {
    // What is delivered from here on starts another one.
    soon = null
    return readDue(db, new Date(), {
      pullRequestSnapshot: { staleAt: { not: null } },
    }).catch((error) => {
      console.error(
        "[pulls] read after a delivery failed",
        error instanceof Error ? error.name : "error",
      )
    })
  })
  return soon
}

/** Once a minute: reads what is due, the longest waiting first. */
export async function tick(db: Db, now: Date): Promise<string> {
  const read = await readDue(db, now)
  return read === 0 ? "idle" : `read ${read}`
}

async function readDue(
  db: Db,
  now: Date,
  where: Prisma.RepoWhereInput = {},
): Promise<number> {
  const repos = await db.repo.findMany({
    where,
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
  return read
}
