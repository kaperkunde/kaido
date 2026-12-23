import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { ForgeOpenPullRequest } from "@/lib/core/contracts/forge"
import { wakeRepo } from "@/lib/core/fix/queue"
import { forgeFor } from "@/lib/core/forge"
import type { Db } from "@/lib/db"
import type { PullRunTrigger, Repo } from "@/lib/generated/prisma/client"
import { PULLS } from "@/lib/strings/pulls"

import { fixClaim } from "./claims"
import { activeKey } from "./store"

/**
 * Which open pull requests the fixer takes up. Code decides from facts it can
 * read; the team's rule goes into the task and can only narrow that down.
 */

/** Until a person pushes or asks again. */
export const MAX_TRIES = 2

export type CareOutcome = {
  started: number
  /** Left out: tried as often as Kaido tries by itself. */
  atLimit: number
  unreadable: string[]
}

type Found = ForgeOpenPullRequest

/** The facts alone. `bases` are what other open pull requests go into. */
export function needsWork(
  pull: Found,
  repo: Pick<Repo, "baseBranch" | "targetBranch">,
  bases: Set<string>,
): boolean {
  // A branch others are merged into is not a branch to push fixes to.
  const shared =
    pull.head === repo.baseBranch ||
    pull.head === repo.targetBranch ||
    bases.has(pull.head)
  return (
    pull.ownBranch &&
    !pull.draft &&
    !shared &&
    Boolean(pull.headSha) &&
    (pull.checks === "failed" || pull.conflicts === true)
  )
}

/**
 * Whether the count of tries starts again, and whether another try is allowed.
 * A bot's push starts nothing again: bots rebase for ever.
 */
export async function tries(
  db: Db,
  repoId: string,
  pull: Pick<Found, "number" | "headSha" | "headByPerson">,
  asked: boolean,
): Promise<{ fresh: boolean; allowed: boolean }> {
  const worked = await db.pullRun.findMany({
    where: { repoId, prNumber: pull.number, worked: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { fresh: true, startSha: true, headSha: true },
    take: 20,
  })
  const [last] = worked
  const pushed =
    last !== undefined &&
    pull.headByPerson &&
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
  input: { trigger: PullRunTrigger; askedBy?: string; now: Date },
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
  const bases = new Set(listed.pullRequests.map((pull) => pull.base))
  let queued = 0
  for (const pull of listed.pullRequests) {
    if (!needsWork(pull, repo, bases)) continue
    const key = activeKey(repo.id, pull.number)
    if (await db.pullRun.findUnique({ where: { activeKey: key } })) continue
    if (await fixClaim(db, repo.id, pull)) continue
    const again = await tries(db, repo.id, pull, input.trigger !== "schedule")
    if (!again.allowed) {
      outcome.atLimit++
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
    select: { pullCare: true },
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
  const outcome: CareOutcome = { started: 0, atLimit: 0, unreadable: [] }
  for (const repo of repos) {
    try {
      await careForRepo(db, repo, input, outcome)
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
