import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { ForgeOpenPullRequest } from "@/lib/core/contracts/forge"
import { ownListed } from "@/lib/core/batches/line"
import { wakeRepo } from "@/lib/core/fix/queue"
import { forgeFor } from "@/lib/core/forge"
import type { Db } from "@/lib/db"
import type { PullRunTrigger, Repo } from "@/lib/generated/prisma/client"
import { PULLS } from "@/lib/strings/pulls"

import { fixClaim } from "./claims"
import { droppedByRenovate } from "./dropped"
import { isJudged, leftFor, ownFixRun } from "./judge"
import { activeKey } from "./store"

/**
 * Which open pull requests the fixer takes up. Code decides from facts it can
 * read; the team's rule goes into the task and can only narrow that down.
 * Where Kaido may merge and close, that is every one that is not a person's.
 */

/** Until a person pushes or asks again. */
export const MAX_TRIES = 2
/**
 * Runs the rule starts for one pull request before a person presses "Run the
 * fixer": a push that looks like a person's starts the two tries again.
 */
export const MAX_RULE_RUNS = 6
/** Maximum configurable rolling cap; the organization defaults to ten. */
export const MAX_PULL_RUNS_PER_DAY = 1000
const DAY_MS = 24 * 60 * 60_000

const scheduledWindow = (orgId: string, now: Date) => ({
  orgId,
  trigger: "schedule" as const,
  createdAt: { gt: new Date(now.getTime() - DAY_MS) },
})

export async function ruleCapReached(
  db: Db,
  orgId: string,
  now: Date,
  limit: number,
) {
  return (
    (await db.pullRun.count({ where: scheduledWindow(orgId, now) })) >= limit
  )
}

/** When another slot opens, including if a lowered limit is already exceeded. */
export async function ruleCapView(
  db: Db,
  orgId: string,
  now: Date,
  limit: number,
) {
  const where = scheduledWindow(orgId, now)
  const used = await db.pullRun.count({ where })
  const capReached = used >= limit
  const last = capReached
    ? await db.pullRun.findFirst({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: limit - 1,
        select: { createdAt: true },
      })
    : null
  return {
    scheduledRunsPerDay: limit,
    scheduledRunsUsed: used,
    capReached,
    nextScheduledSlotAt: last
      ? new Date(last.createdAt.getTime() + DAY_MS).toISOString()
      : null,
  }
}

export type CareOutcome = {
  started: number
  /** Left out: tried as often as Kaido tries by itself. */
  atLimit: number
  /** The rule has started as many runs as it may in a day. */
  capped: boolean
  unreadable: string[]
}

type Found = ForgeOpenPullRequest

type Branches = Pick<Repo, "baseBranch" | "targetBranch">

/**
 * A branch others are merged into is not a branch to push fixes to. `bases`
 * are what the open pull requests go into.
 */
export function sharedHead(
  head: string,
  repo: Branches,
  listed: { defaultBranch: string | null; pullRequests: Pick<Found, "base">[] },
): boolean {
  return (
    head === repo.baseBranch ||
    head === repo.targetBranch ||
    head === listed.defaultBranch ||
    listed.pullRequests.some((pull) => pull.base === head)
  )
}

/** The facts alone. */
export function needsWork(
  pull: Parameters<typeof droppedByRenovate>[0] &
    Pick<Found, "ownBranch" | "draft" | "headSha" | "checks" | "conflicts">,
): boolean {
  return (
    pull.ownBranch &&
    !pull.draft &&
    !droppedByRenovate(pull) &&
    Boolean(pull.headSha) &&
    // Cancelled ones only have to run again, which needs no session (./run).
    (pull.checks === "failed" ||
      pull.checks === "cancelled" ||
      pull.conflicts === true)
  )
}

/** Nothing to fix, but it can be judged. One on hold is looked at later. */
const canBeJudged = (pull: Found) =>
  pull.ownBranch &&
  !pull.draft &&
  !droppedByRenovate(pull) &&
  Boolean(pull.headSha) &&
  (pull.checks === "passed" || pull.checks === "running")

/**
 * Whether the count of tries starts again, and whether another try is allowed.
 * A bot's push starts nothing again: bots rebase for ever. `anyPush`: it does,
 * for one that only has to be judged, as a new head is another change.
 */
export async function tries(
  db: Db,
  repoId: string,
  pull: Pick<Found, "number" | "headSha" | "headByPerson">,
  asked: boolean,
  anyPush = false,
): Promise<{ fresh: boolean; allowed: boolean }> {
  const worked = await db.pullRun.findMany({
    where: { repoId, prNumber: pull.number, worked: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      fresh: true,
      startSha: true,
      headSha: true,
      closeWhy: true,
      holdWhy: true,
      waitingForIssueId: true,
    },
    take: 20,
  })
  const [last] = worked
  if (!asked) {
    // It said that this one can be closed, or needs a step outside the code:
    // that is for a person to answer. Or it waits for an issue it filed.
    if (
      (last?.closeWhy || last?.holdWhy || last?.waitingForIssueId) &&
      last.headSha === pull.headSha
    ) {
      return { fresh: false, allowed: false }
    }
    const pressed = await db.pullRun.findFirst({
      where: { repoId, prNumber: pull.number, trigger: "button" },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    })
    const byRule = await db.pullRun.count({
      where: {
        repoId,
        prNumber: pull.number,
        trigger: "schedule",
        attempts: { gt: 0 },
        ...(pressed ? { createdAt: { gt: pressed.createdAt } } : {}),
      },
    })
    if (byRule >= MAX_RULE_RUNS) return { fresh: false, allowed: false }
  }
  const pushed =
    last !== undefined &&
    (pull.headByPerson || anyPush) &&
    pull.headSha !== last.startSha &&
    pull.headSha !== last.headSha
  if (asked || !last || pushed) return { fresh: true, allowed: true }
  const since = worked.findIndex((run) => run.fresh)
  const count = since === -1 ? worked.length : since + 1
  return { fresh: false, allowed: count < MAX_TRIES }
}

async function careForRepo(
  db: Db,
  repo: Repo,
  input: {
    trigger: PullRunTrigger
    askedBy?: string
    now: Date
    /** Kaido may merge and close by the rule. */
    judge: boolean
    scheduledRunsPerDay: number
  },
  outcome: CareOutcome,
) {
  const linked = await forgeFor(db, repo.id)
  const listed = linked.ok
    ? await linked.forge.listOpenPullRequests(linked.repo)
    : linked
  if (!listed.ok) {
    outcome.unreadable.push(repo.fullName)
    return
  }
  let queued = 0
  // Broken ones first: judging the others must not use up the day's runs.
  const found = listed.pullRequests
    .map((pull) => ownListed(repo, pull))
    .sort((a, b) => Number(needsWork(b)) - Number(needsWork(a)))
  for (const pull of found) {
    const red = needsWork(pull)
    if (!red && !(input.judge && canBeJudged(pull))) continue
    if (sharedHead(pull.head, repo, listed)) continue
    const judging =
      input.judge && !leftFor(pull) && !(await ownFixRun(db, repo.id, pull))
    if (!red && !judging) continue
    const key = activeKey(repo.id, pull.number)
    if (await db.pullRun.findUnique({ where: { activeKey: key } })) continue
    if (await fixClaim(db, repo.id, pull)) continue
    const byRule = input.trigger === "schedule"
    if (byRule && judging && (await isJudged(db, repo.id, pull, red))) continue
    const again = await tries(db, repo.id, pull, !byRule, !red)
    if (!again.allowed) {
      outcome.atLimit++
      continue
    }
    if (
      byRule &&
      (await ruleCapReached(
        db,
        repo.orgId,
        input.now,
        input.scheduledRunsPerDay,
      ))
    ) {
      outcome.capped = true
      break
    }
    const { count } = await db.pullRun.createMany({
      // Somebody else may have queued it a moment ago.
      skipDuplicates: true,
      data: {
        orgId: repo.orgId,
        repoId: repo.id,
        prNumber: pull.number,
        activeKey: key,
        title: pull.title.slice(0, 300),
        headRef: pull.head,
        baseRef: pull.base,
        trigger: input.trigger,
        askedBy: input.askedBy,
        fresh: again.fresh,
        judging,
        startSha: pull.headSha,
        headSha: pull.headSha,
        createdAt: input.now,
        updatedAt: input.now,
        timeline: [
          {
            at: input.now.toISOString(),
            event: "Queued",
            ...(input.askedBy ? { detail: `by ${input.askedBy}` } : {}),
          },
        ],
      },
    })
    queued += count
  }
  outcome.started += queued
  if (queued) await wakeRepo(db, repo.id, "pull requests queued")
}

/**
 * One look at every repository with fixing on: on the review's schedule, or
 * because a person asked.
 */
export async function startPullCare(
  db: Db,
  input: {
    orgId: string
    trigger: "schedule" | "button"
    askedBy?: string
    now: Date
  },
): Promise<Result<CareOutcome>> {
  const org = await db.organization.findUniqueOrThrow({
    where: { id: input.orgId },
    select: { pullCare: true, pullJudge: true, pullRunsPerDay: true },
  })
  if (!org.pullCare) return fail("CONFLICT", PULLS.careOff)
  const repos = await db.repo.findMany({
    where: {
      orgId: input.orgId,
      fixingEnabled: true,
      connection: { provider: "github" },
    },
    orderBy: { fullName: "asc" },
  })
  const outcome: CareOutcome = {
    started: 0,
    atLimit: 0,
    capped: false,
    unreadable: [],
  }
  for (const repo of repos) {
    try {
      await careForRepo(
        db,
        repo,
        {
          ...input,
          judge: org.pullJudge,
          scheduledRunsPerDay: org.pullRunsPerDay,
        },
        outcome,
      )
    } catch (error) {
      // Only the class of error: a message may carry a title.
      console.error(
        "[pulls] care failed",
        error instanceof Error ? error.name : "error",
      )
      outcome.unreadable.push(repo.fullName)
    }
  }
  return ok(outcome)
}
