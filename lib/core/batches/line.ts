import { ok, type Result } from "@kaperkunde/next-kit"
import picomatch from "picomatch"
import { z } from "zod"

import type {
  ForgeAdapter,
  ForgeCheckRun,
  ForgeOpenPullRequest,
  RepoName,
} from "@/lib/core/contracts/forge"
import { onlyHeld } from "@/lib/core/forge/bots"
import { seenInBatch } from "@/lib/core/fix/failures"
import type { Db } from "@/lib/db"
import {
  Prisma,
  type FixRun,
  type MergeEntry,
  type PullRun,
  type Repo,
} from "@/lib/generated/prisma/client"
import { PROTECTED_WORKFLOWS } from "@/lib/strings/trust"

import type { SeenRun } from "./history"

/**
 * The line for a batch (./run). A run that would merge now, but for the slow
 * checks, joins it instead, and does so again at each look: `okAt` says that
 * all that stands before a merge held a moment ago. What a batch found out is
 * left on the entry for the run to act on.
 */

export type Batching = Pick<Repo, "batching" | "slowChecks">

/**
 * The slow checks that a skipped job may stand for. A matrix is not worked out
 * then: its name is there without the part in brackets, or with the expression
 * as it is in the workflow. A job that calls a workflow is there without the
 * jobs of that.
 */
function slowOf(name: string, slow: string[]): string[] {
  const words = name
    .split(/\$\{\{.*?\}\}/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  const shape = new RegExp(`^${words.join(".+")}( \\(.*| / .*)?$`)
  return slow.filter((one) => shape.test(one))
}

/**
 * The checks of a pull request itself. With batching the slow ones are its
 * batch's to pass, so here they never stand in the way. Without it, one that
 * was `skipped` has not run.
 */
export function ownChecks(
  { batching, slowChecks }: Batching,
  runs: ForgeCheckRun[],
): { runs: ForgeCheckRun[]; skipped: string[] } {
  if (slowChecks.length === 0) return { runs, skipped: [] }
  if (batching) {
    return {
      runs: [
        ...runs.filter(({ name }) => !slowChecks.includes(name)),
        ...slowChecks.map((name) => ({
          name,
          state: "passed" as const,
          url: null,
        })),
      ],
      skipped: [],
    }
  }
  const rest = runs.filter(
    (run) => !run.skipped || slowOf(run.name, slowChecks).length === 0,
  )
  const skipped = runs
    .filter((run) => !rest.includes(run))
    .flatMap(({ name }) => slowOf(name, slowChecks))
    .filter((name) => !rest.some((run) => run.name === name))
  return { runs: rest, skipped: [...new Set(skipped)] }
}

/**
 * The same for a pull request as the forge lists it, so that the list and the
 * rule never wait for, or have fixed, what a batch is there to run.
 */
export function ownListed<
  T extends Pick<
    ForgeOpenPullRequest,
    "checks" | "pending" | "failed" | "cancelled" | "ran"
  >,
>({ batching, slowChecks }: Batching, pull: T): T {
  // Not where only some of them are known.
  if (!batching || !pull.ran?.some((name) => slowChecks.includes(name))) {
    return pull
  }
  const own = (names: string[] = []) =>
    names.filter((name) => !slowChecks.includes(name))
  const [pending, failed, cancelled] = [
    own(pull.pending),
    own(pull.failed),
    own(pull.cancelled),
  ]
  const checks =
    failed.length > 0
      ? "failed"
      : pending.length > 0
        ? onlyHeld(pending)
          ? "held"
          : "running"
        : cancelled.length > 0
          ? "cancelled"
          : "passed"
  return { ...pull, checks, pending, failed, cancelled }
}

const verdict = z.union([
  z.object({
    failed: z.array(
      z.object({
        name: z.string(),
        state: z.literal("failed"),
        url: z.string().nullable(),
        suiteId: z.string().nullish(),
        seen: seenInBatch.optional(),
      }),
    ),
  }),
  z.object({ stop: z.string(), unfinished: z.boolean().optional() }),
])
/**
 * `failed`: as if these failed on it. `stop`: a person decides, and why.
 * `unfinished`: because its checks took too long.
 */
export type BatchVerdict = z.output<typeof verdict>

/** What its batch found out about this commit. */
export function verdictOn(
  entry: Pick<MergeEntry, "headSha" | "verdict"> | null,
  head: string | null,
): { failed: SeenRun[]; stop: string | null; unfinished: boolean } {
  const read =
    entry?.headSha === head ? verdict.safeParse(entry?.verdict) : null
  return {
    failed: read?.success && "failed" in read.data ? read.data.failed : [],
    stop: read?.success && "stop" in read.data ? read.data.stop : null,
    unfinished: Boolean(
      read?.success && "stop" in read.data && read.data.unfinished,
    ),
  }
}

/**
 * Its session has done what it could about the verdict, without a new commit.
 * That is used up: read again it would be a second failure that never was. Once
 * its own checks pass it joins the line anew. Whether there was one.
 */
export async function forgetVerdict(
  db: Db,
  owner: { fixRunId: string } | { pullRunId: string },
): Promise<boolean> {
  const { count } = await db.mergeEntry.deleteMany({
    where: { ...owner, batchId: null, verdict: { not: Prisma.DbNull } },
  })
  return count > 0
}

export const entryOf = (db: Db, repoId: string, prNumber: number) =>
  db.mergeEntry.findUnique({
    where: { repoId_prNumber: { repoId, prNumber } },
  })

/** Database migrations: their order matters, so each is tested by itself. */
const MIGRATIONS = [
  "**/migrations/**",
  "**/migration/**",
  "**/migrate/**",
  "**/alembic/**",
  "**/*.sql",
  "**/schema.prisma",
  "**/db/schema.rb",
]
/** One with more files than this is not compared with others. */
const FILES_MAX = 1000

/** Takes a place in the line, or says that it is still ready. */
export async function joinLine(
  db: Db,
  { forge, repo }: { forge: ForgeAdapter; repo: RepoName },
  input: {
    repo: Pick<Repo, "id" | "protectedPaths">
    prNumber: number
    base: string
    headSha: string
    workflows: boolean
  } & ({ pullRunId: string } | { fixRunId: string }),
  now: Date,
): Promise<Result<{ joined: boolean }>> {
  const { repo: stored, prNumber, base, headSha, workflows } = input
  const owner = {
    pullRunId: "pullRunId" in input ? input.pullRunId : null,
    fixRunId: "fixRunId" in input ? input.fixRunId : null,
  }
  const there = await entryOf(db, stored.id, prNumber)
  if (
    there?.headSha === headSha &&
    there.base === base &&
    there.pullRunId === owner.pullRunId &&
    there.fixRunId === owner.fixRunId
  ) {
    await db.mergeEntry.updateMany({
      where: { id: there.id },
      data: { okAt: now },
    })
    return ok({ joined: false })
  }
  const changed = await forge.readPullFiles(repo, prNumber)
  if (!changed.ok) return changed
  const files = [
    ...new Set(
      changed.files.flatMap(({ path, from }) => (from ? [from, path] : [path])),
    ),
  ]
  const isAlone = picomatch(
    [...stored.protectedPaths, PROTECTED_WORKFLOWS, ...MIGRATIONS],
    { dot: true },
  )
  const data = {
    ...owner,
    base,
    headSha,
    workflows,
    files: files.slice(0, FILES_MAX),
    alone: files.length > FILES_MAX || files.some((file) => isAlone(file)),
    batchId: null,
    position: 0,
    readyAt: now,
    okAt: now,
    redBase: null,
    redAt: null,
  }
  if (there) await db.mergeEntry.deleteMany({ where: { id: there.id } })
  await db.mergeEntry.createMany({
    skipDuplicates: true,
    data: { ...data, repoId: stored.id, prNumber },
  })
  return ok({ joined: true })
}

/**
 * Whether its run still wants what the entry stands for. One with a verdict
 * stays until its run is over or has another commit: else a merge that waits
 * for a person would be tested again and again.
 */
export function inLine(
  entry: MergeEntry & { pullRun: PullRun | null; fixRun: FixRun | null },
): boolean {
  const { pullRun: pull, fixRun: fix } = entry
  const judged = entry.verdict !== null
  if (pull) {
    return (
      pull.activeKey !== null &&
      pull.merge &&
      pull.headSha === entry.headSha &&
      pull.baseRef === entry.base &&
      (judged ||
        (pull.state === "checking" &&
          pull.blockedOn === null &&
          pull.heldById === null &&
          pull.outsideAt === null &&
          pull.protectedFiles.length === 0))
    )
  }
  return (
    fix !== null &&
    fix.strategy === "merge_dev" &&
    fix.targetBranch === entry.base &&
    fix.headSha === entry.headSha &&
    (fix.state === "waiting_ci" ||
      (judged &&
        [
          "queued",
          "starting",
          "session_running",
          "blocked",
          "paused",
          "branch_pushed",
          "waiting_outside",
        ].includes(fix.state)))
  )
}
