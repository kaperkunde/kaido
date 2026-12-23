import type { ForgePullRequestState } from "@/lib/core/contracts/forge"
import { forgeFor } from "@/lib/core/forge"
import type { Db } from "@/lib/db"
import type { PullRun } from "@/lib/generated/prisma/client"
import { PULL_RUN } from "@/lib/strings/pulls"

/** The pull request as it is now, and its branch's head. */
export async function look(db: Db, run: Pick<PullRun, "repoId" | "prNumber">) {
  const linked = await forgeFor(db, run.repoId)
  if (!linked.ok) return linked
  const found = await linked.forge.getPullRequest(linked.repo, run.prNumber)
  if (!found.ok) return found
  const pr = found.pullRequest
  // The branch itself: a pull request's head can lag a push by a moment.
  const branch = pr.ownBranch
    ? await linked.forge.getBranch(linked.repo, pr.head)
    : null
  if (branch && !branch.ok) return branch
  const sha = branch ? (branch.branch?.sha ?? null) : pr.headSha
  return { ok: true as const, linked, pr, sha }
}

/** Why the run no longer fits its pull request, or null. */
export function changed(
  pr: ForgePullRequestState,
  sha: string | null,
  run: Pick<PullRun, "headRef" | "baseRef">,
  expected: string,
): string | null {
  if (pr.state === "closed") return PULL_RUN.closed
  if (pr.draft) return PULL_RUN.draft
  if (pr.base !== run.baseRef) return PULL_RUN.rebased
  if (pr.head !== run.headRef || sha !== expected) return PULL_RUN.pushed
  return null
}
