import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { advance } from "@/lib/core/fix/machine"
import { advancePull } from "@/lib/core/pulls/run"
import type { Db } from "@/lib/db"
import type { MergeEntry } from "@/lib/generated/prisma/client"
import { BATCH } from "@/lib/strings/batches"

import { batchKey, branchFor, lineOf, moveBatch, UNDER_WAY } from "./store"

/** What a person does about a batch. */

type By = { orgId: string; by: string; now: Date }

/** Their merges are off, and each run says so at once. */
async function leave(db: Db, entries: MergeEntry[], stop: string, now: Date) {
  await db.mergeEntry.updateMany({
    where: { id: { in: entries.map(({ id }) => id) } },
    data: { batchId: null, verdict: { stop } },
  })
  for (const { pullRunId, fixRunId } of entries) {
    const pull = pullRunId
      ? await db.pullRun.findUnique({ where: { id: pullRunId } })
      : null
    if (pull?.state === "checking") await advancePull(db, pull, now)
    const fix = fixRunId
      ? await db.fixRun.findUnique({ where: { id: fixRunId } })
      : null
    if (fix?.state === "waiting_ci") await advance(db, fix, now)
  }
}

/** Also one that only waits for its turn. The others are tested without it. */
export async function takeOut(
  db: Db,
  { orgId, by, now, repoId, number }: By & { repoId: string; number: number },
): Promise<Result<{ number: number }>> {
  const entry = await db.mergeEntry.findFirst({
    where: { repoId, prNumber: number, repo: { orgId } },
    include: { batch: true },
  })
  if (!entry || entry.verdict) return fail("NOT_FOUND", BATCH.noBatch)
  const { batch } = entry
  if (batch?.state === "landing") return fail("CONFLICT", BATCH.landing)
  // Whatever a pass is about to do with it fails now, and it looks again.
  if (batch && !(await moveBatch(db, batch, {}, now, BATCH.takenOut(by)))) {
    return fail("CONFLICT", BATCH.landing)
  }
  await leave(db, [entry], BATCH.takenOut(by), now)
  return ok({ number })
}

/**
 * For a hold: it leaves the line without a word against it, so that it gets in
 * again by itself afterwards. Refused only while it is being merged.
 */
export async function takeOutOfLine(
  db: Db,
  {
    repoId,
    number,
    by,
    now,
  }: { repoId: string; number: number; by: string; now: Date },
): Promise<Result> {
  const entry = await db.mergeEntry.findFirst({
    where: { repoId, prNumber: number },
    include: { batch: true },
  })
  if (!entry) return ok()
  const { batch } = entry
  if (batch?.state === "landing") return fail("CONFLICT", BATCH.landing)
  if (
    batch &&
    UNDER_WAY.includes(batch.state) &&
    !(await moveBatch(db, batch, {}, now, BATCH.takenOut(by)))
  ) {
    return fail("CONFLICT", BATCH.landing)
  }
  await db.mergeEntry.deleteMany({ where: { id: entry.id } })
  return ok()
}

export async function stopBatch(
  db: Db,
  { orgId, by, now, batchId }: By & { batchId: string },
): Promise<Result<{ batchId: string }>> {
  const batch = await db.mergeBatch.findFirst({
    where: { id: batchId, repo: { orgId } },
  })
  if (!batch || !UNDER_WAY.includes(batch.state)) {
    return fail("NOT_FOUND", BATCH.notFound)
  }
  if (batch.state === "landing") return fail("CONFLICT", BATCH.landing)
  const entries = await db.mergeEntry.findMany({ where: { batchId } })
  const said = BATCH.stoppedBy(by)
  // The next pass removes its branches.
  const stopped = await moveBatch(
    db,
    batch,
    { state: "stopped", outcome: said },
    now,
    said,
  )
  if (!stopped) return fail("CONFLICT", BATCH.landing)
  await leave(db, entries, said, now)
  return ok({ batchId })
}

/** Do the slow checks run on such a branch? Nothing is merged. */
export async function tryBatching(
  db: Db,
  { orgId, now, repoId }: Omit<By, "by"> & { repoId: string },
): Promise<Result<{ batchId: string }>> {
  const repo = await db.repo.findFirst({
    where: { id: repoId, orgId },
    include: { connection: { select: { provider: true } } },
  })
  if (!repo) return fail("NOT_FOUND", "That repository does not exist.")
  if (repo.connection.provider !== "github") {
    return fail("INVALID", BATCH.github)
  }
  if (repo.slowChecks.length === 0) return fail("INVALID", BATCH.noNames)
  const base =
    repo.strategy === "merge_dev" && repo.targetBranch
      ? repo.targetBranch
      : repo.baseBranch
  const activeKey = batchKey(repo.id, base)
  const { count } = await db.mergeBatch.createMany({
    skipDuplicates: true,
    data: {
      repoId: repo.id,
      base,
      activeKey,
      state: "building",
      trial: true,
      checks: repo.slowChecks,
      branch: branchFor(base),
      createdAt: now,
      updatedAt: now,
      timeline: [lineOf(BATCH.trialMessage, now)],
    },
  })
  const there = await db.mergeBatch.findUnique({ where: { activeKey } })
  if (count === 0 || !there) {
    return fail("CONFLICT", there?.trial ? BATCH.trialRuns : BATCH.busy)
  }
  return ok({ batchId: there.id })
}
