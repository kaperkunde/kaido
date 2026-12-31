import { TRIED } from "@/lib/core/pulls/tried"
import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { ForgeOpenPullRequest } from "@/lib/core/contracts/forge"
import { ownListed } from "@/lib/core/batches/line"
import { wakeRepo } from "@/lib/core/fix/queue"
import { repairsChecks } from "@/lib/core/fix/states"
import { forgeFor } from "@/lib/core/forge"
import type { Db } from "@/lib/db"
import type {
  PullRun,
  PullRunTrigger,
  Repo,
} from "@/lib/generated/prisma/client"
import { PULL_RUN, PULLS } from "@/lib/strings/pulls"

import { fixClaim } from "./claims"
import { droppedByRenovate } from "./dropped"
import { isJudged, leftFor, ownFixRun } from "./judge"
import { listOpenPulls } from "./list"
import type { StoredPull } from "./snapshot"
import { activeKey, isOver } from "./store"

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

/**
 * Conflicts get at most half of the day's runs: they come all day long, and
 * would leave none for the failing checks that the scheduled look finds.
 */
export async function conflictCapReached(
  db: Db,
  orgId: string,
  now: Date,
  limit: number,
) {
  const where = { ...scheduledWindow(orgId, now), conflicted: true }
  return (await db.pullRun.count({ where })) >= Math.ceil(limit / 2)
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

/** Conflicts are all that is wrong with it. The fixer solves those unasked. */
export const onlyConflicts = (pull: Parameters<typeof needsWork>[0]) =>
  needsWork(pull) && pull.conflicts === true && pull.checks !== "failed"

/**
 * Renovate and Dependabot rebase their own, and stop doing so once somebody
 * else pushed. Theirs are left to them for a day.
 */
const BOT_MS = DAY_MS
const UPDATE_BOT = /^(renovate(-bot)?|dependabot)(\[bot\])?$/i

/** Its newest commit is one that the fixer added. */
const lastByFixer = (
  pull: Pick<StoredPull, "headSha">,
  runs: Pick<PullRun, "startSha" | "headSha">[],
): boolean =>
  runs.some(
    (run) => run.headSha === pull.headSha && run.startSha !== run.headSha,
  )

/** How long nobody has pushed before the fixer adds commits unasked. */
const QUIET_MS = 60 * 60_000

/**
 * For whom the fixer leaves the conflicts alone for now, and until when. An
 * update bot may rebase its own. A person, or a session of theirs, may still be
 * at work: a commit of the fixer's would have their next push refused. Neither
 * where the last push was the fixer's. `runs`: all of the fixer's on it.
 */
export function leftTo(
  pull: Pick<
    StoredPull,
    "isBot" | "author" | "conflictsSince" | "headSha" | "headSince"
  >,
  byPerson: boolean,
  runs: Pick<PullRun, "startSha" | "headSha">[],
  now: Date,
): { who: "update_bot" | "author"; until: Date } | null {
  if (lastByFixer(pull, runs)) return null
  const after = (since: string | null, ms: number) =>
    new Date(+new Date(since ?? now) + ms)
  const left =
    pull.isBot && UPDATE_BOT.test(pull.author)
      ? {
          who: "update_bot" as const,
          until: after(pull.conflictsSince, BOT_MS),
        }
      : byPerson
        ? { who: "author" as const, until: after(pull.headSince, QUIET_MS) }
        : null
  return left && left.until > now ? left : null
}

/** A run that ended so says nothing about the conflicts. */
const NOT_TRIED: (string | null)[] = [
  PULL_RUN.fine,
  PULL_RUN.fixingOff,
  PULL_RUN.careOff,
  PULL_RUN.notMerged(PULL_RUN.careOff),
]

/**
 * The run on this very commit came back without having solved its conflicts, or
 * a person stopped it: what comes next is for a person to say.
 */
export const leftConflicts = (
  run:
    | Pick<
        PullRun,
        "state" | "conflicted" | "startSha" | "headSha" | "verdict" | "outcome"
      >
    | undefined,
  head: string,
): boolean =>
  run !== undefined &&
  isOver(run.state) &&
  run.headSha === head &&
  (run.verdict === "close" ||
    (run.conflicted &&
      (run.state === "cancelled"
        ? !NOT_TRIED.includes(run.outcome)
        : run.state !== "passed" && run.startSha === run.headSha)))

/** Nothing to fix, but it can be judged. One on hold is looked at later. */
const canBeJudged = (pull: Found) =>
  pull.ownBranch &&
  !pull.draft &&
  !droppedByRenovate(pull) &&
  Boolean(pull.headSha) &&
  (pull.checks === "passed" || pull.checks === "running")

type Tried = Pick<PullRun, keyof typeof TRIED>

type Tries = { fresh: boolean; allowed: boolean }

/**
 * Whether the count of tries starts again, and whether another try is allowed.
 * A bot's push starts nothing again: bots rebase for ever. `anyPush`: it does,
 * for one that only has to be judged, as a new head is another change.
 */
export async function tries(
  db: Db,
  repoId: string,
  pull: Parameters<typeof triesOf>[1] & Pick<Found, "number">,
  asked: boolean,
  anyPush = false,
): Promise<Tries> {
  const runs = await db.pullRun.findMany({
    where: { repoId, prNumber: pull.number },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: TRIED,
  })
  return triesOf(runs, pull, asked, anyPush)
}

/** The same, from all runs on it, newest first. */
export function triesOf(
  runs: Tried[],
  pull: Pick<Found, "headSha" | "headByPerson" | "conflicts">,
  asked: boolean,
  anyPush = false,
): Tries {
  const worked = runs.filter((run) => run.worked)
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
    const pressed = runs.find((run) => run.trigger === "button")
    const byRule = runs.filter(
      (run) =>
        run.trigger === "schedule" &&
        run.attempts > 0 &&
        (!pressed || run.createdAt > pressed.createdAt),
    )
    if (byRule.length >= MAX_RULE_RUNS) return { fresh: false, allowed: false }
  }
  const pushed =
    last !== undefined &&
    (pull.headByPerson || anyPush) &&
    pull.headSha !== last.startSha &&
    pull.headSha !== last.headSha
  // It got green then, and the base branch moved on: no try has failed.
  const solved =
    pull.conflicts === true &&
    last?.state === "passed" &&
    last.headSha === pull.headSha
  if (asked || !last || pushed || solved) return { fresh: true, allowed: true }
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
    /** Only these, by number and head, with nothing but conflicts. */
    conflicts?: Map<number, string>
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
  /** Whose conflicts wait for another one. Those in `conflicts` do not. */
  const { behind } =
    input.trigger === "schedule" &&
    !input.conflicts &&
    found.some(onlyConflicts)
      ? await listOpenPulls(
          db,
          repo.orgId,
          { repoId: repo.id, limit: 0 },
          input.now,
        )
      : { behind: [] }
  for (const pull of found) {
    const red = needsWork(pull)
    const clash = onlyConflicts(pull)
    if (
      input.conflicts &&
      // Another head was pushed since the list was read.
      !(clash && input.conflicts.get(pull.number) === pull.headSha)
    ) {
      continue
    }
    if (
      clash &&
      behind.some(
        ({ number, head }) => number === pull.number && head === pull.headSha,
      )
    ) {
      continue
    }
    if (!red && !(input.judge && canBeJudged(pull))) continue
    if (sharedHead(pull.head, repo, listed)) continue
    let judging =
      input.judge && !leftFor(pull) && !(await ownFixRun(db, repo.id, pull))
    if (!red && !judging) continue
    const key = activeKey(repo.id, pull.number)
    if (await db.pullRun.findUnique({ where: { activeKey: key } })) continue
    if (await fixClaim(db, repo.id, pull)) continue
    const byRule = input.trigger === "schedule"
    if (byRule && pull.checks === "failed") {
      // The session that wrote it gets them (`protectedChecks`).
      const own = await db.fixRun.findFirst({
        where: { repoId: repo.id, prNumber: pull.number },
        orderBy: { number: "desc" },
      })
      if (own?.headSha === pull.headSha && repairsChecks(own)) continue
    }
    if (byRule && judging && (await isJudged(db, repo.id, pull, red))) {
      // Who merges it is settled. Its conflicts are solved for them.
      if (!clash) continue
      judging = false
    }
    if (byRule && clash) {
      const last = await db.pullRun.findFirst({
        where: { repoId: repo.id, prNumber: pull.number },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      })
      if (leftConflicts(last ?? undefined, pull.headSha)) continue
    }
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
    if (
      byRule &&
      clash &&
      (await conflictCapReached(
        db,
        repo.orgId,
        input.now,
        input.scheduledRunsPerDay,
      ))
    ) {
      continue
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
        conflicted: pull.conflicts === true,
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

const nothingYet = (): CareOutcome => ({
  started: 0,
  atLimit: 0,
  capped: false,
  unreadable: [],
})

/**
 * Between two looks: the ones the list says the fixer solves the conflicts of
 * (./conflicts). They count towards the day's runs as any other.
 */
export async function careForConflicts(
  db: Db,
  repoId: string,
  conflicts: Map<number, string>,
  now: Date,
): Promise<void> {
  const repo = await db.repo.findUniqueOrThrow({
    where: { id: repoId },
    include: { org: { select: { pullJudge: true, pullRunsPerDay: true } } },
  })
  await careForRepo(
    db,
    repo,
    {
      trigger: "schedule",
      now,
      judge: repo.org.pullJudge,
      scheduledRunsPerDay: repo.org.pullRunsPerDay,
      conflicts,
    },
    nothingYet(),
  )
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
  const outcome = nothingYet()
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
