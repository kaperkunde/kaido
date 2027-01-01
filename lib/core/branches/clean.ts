import { forgeFor } from "@/lib/core/forge"
import { FINAL_STATES, UNFINISHED_STATES } from "@/lib/core/fix/states"
import { timelineOf } from "@/lib/core/fix/store"
import type { Db } from "@/lib/db"
import type { FixRun, FixState, Repo } from "@/lib/generated/prisma/client"
import { CLEANED } from "@/lib/strings/branches"

/**
 * Deletes the branch of a fix once its pull request is over: merged, and the
 * branch is still at the commit that was merged, or closed with every commit of
 * it in the base branch. Whatever else there is stays. It follows the runs and
 * not the event, so that a webhook or an answer that never came loses nothing.
 */

const HOUR = 60 * 60_000
const AGAIN_MS = 6 * HOUR
/** What stands in the way this long after the run stays. */
const GIVE_UP_MS = 30 * 24 * HOUR
/** In one tick: each takes a few requests. */
const AT_ONCE = 5

const OVER: FixState[] = FINAL_STATES.filter(
  (state) => state !== "pr_for_human",
)

/** What a team releases, deploys or works from, by its name. */
const LASTING =
  /^(main|master|trunk|dev|develop|development|next|stable|test|testing|qa|uat|stage|staging|preview|prod|production|live|release|releases|rel|deploy|deploys|deployment|deployments|hotfix|support|gh-pages)([-_./\d].*)?$/i

export const isLasting = (
  name: string,
  repo: Pick<Repo, "baseBranch" | "targetBranch">,
): boolean =>
  LASTING.test(name) || name === repo.baseBranch || name === repo.targetBranch

/** Whether something of Kaido still works on the branch, or needs it. */
async function inUse(db: Db, run: FixRun, branch: string): Promise<boolean> {
  const { repoId } = run
  const fixes = await db.fixRun.count({
    where: {
      repoId,
      state: { in: UNFINISHED_STATES },
      OR: [
        { branch },
        { testBranch: branch },
        { buildsOnId: run.id },
        { waitingForId: run.id },
      ],
    },
  })
  if (fixes > 0) return true
  const pulls = await db.pullRun.count({
    where: {
      repoId,
      activeKey: { not: null },
      OR: [{ headRef: branch }, { baseRef: branch }],
    },
  })
  return pulls > 0
}

/**
 * "gone": it was not there any more. "stays": for good. "later": something is
 * in the way now. "open": its pull request is not over.
 */
type Outcome = "deleted" | "gone" | "stays" | "later" | "open"

async function clean(
  db: Db,
  run: FixRun & { repo: Repo },
  branch: string,
): Promise<Outcome> {
  if (
    isLasting(branch, run.repo) ||
    branch === run.baseBranch ||
    branch === run.targetBranch
  ) {
    return "stays"
  }
  if (await inUse(db, run, branch)) return "later"
  const linked = await forgeFor(db, run.repoId)
  if (!linked.ok) return "later"
  const { forge, repo } = linked
  const found = await forge.getPullRequest(repo, run.prNumber!)
  if (!found.ok) return "later"
  const pr = found.pullRequest
  if (!pr.ownBranch || pr.head !== branch) return "stays"
  if (pr.state === "open") return "open"
  // By the commit, so that what is pushed meanwhile is not taken for merged.
  const at = await forge.getBranch(repo, branch)
  if (!at.ok) return "later"
  if (!at.branch) return "gone"
  const { sha } = at.branch
  if (pr.merged) {
    if (sha !== pr.headSha) return "later"
  } else {
    const own = await forge.commitsSince(repo, pr.base, sha)
    if (!own.ok || own.commits.length > 0) return "later"
  }
  // Right before it goes: a push or a new pull request can have come.
  const last = await forge.readBranchUse(repo, branch)
  if (!last.ok) return "later"
  if (!last.use) return "gone"
  const { isDefault, isProtected, openPull } = last.use
  if (last.use.sha !== sha || isDefault || isProtected || openPull) {
    return "later"
  }
  return (await forge.deleteBranch(repo, branch)).ok ? "deleted" : "later"
}

/** The branches of fixes that are over, the newest first. How many went. */
export async function cleanBranches(db: Db, now: Date): Promise<number> {
  const runs = await db.fixRun.findMany({
    where: {
      state: { in: OVER },
      branch: { not: null },
      prNumber: { not: null },
      branchSettled: false,
      repo: { connection: { provider: "github" } },
      OR: [
        { branchTriedAt: null },
        { branchTriedAt: { lte: new Date(+now - AGAIN_MS) } },
      ],
    },
    orderBy: [
      { branchTriedAt: { sort: "asc", nulls: "first" } },
      { createdAt: "desc" },
    ],
    take: AT_ONCE,
    include: { repo: true },
  })
  let deleted = 0
  for (const run of runs) {
    let outcome: Outcome = "later"
    try {
      outcome = await clean(db, run, run.branch!)
    } catch (error) {
      console.error(
        "[branches] cleaning up failed",
        error instanceof Error ? error.name : "error",
      )
    }
    if (outcome === "deleted") deleted++
    const old = +now - +(run.finishedAt ?? run.createdAt) > GIVE_UP_MS
    await db.fixRun.updateMany({
      where: { id: run.id, state: run.state },
      data: {
        branchTriedAt: now,
        branchSettled: outcome === "later" ? old : outcome !== "open",
        // Nothing of the run itself changed.
        updatedAt: run.updatedAt,
        ...(outcome === "deleted"
          ? {
              timeline: [
                ...timelineOf(run),
                {
                  at: now.toISOString(),
                  event: CLEANED.deleted,
                  detail: run.branch!,
                },
              ],
            }
          : {}),
      },
    })
  }
  return deleted
}
