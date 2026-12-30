import { ok, type Result } from "@kaperkunde/next-kit"

import { forgeFor } from "@/lib/core/forge"
import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"
import { EMPTY_REPO } from "@/lib/strings/fix"

/**
 * Sees to it that a run has a branch to start from. An empty repository has
 * none, so no session could start and no pull request be opened: it gets a
 * first commit with a README. That waits for the first fix, as a repository
 * that was only added may still get its history from elsewhere.
 */
export async function readyBase(
  db: Db,
  run: FixRun,
): Promise<Result<{ made: boolean }>> {
  const linked = await forgeFor(db, run.repoId)
  if (!linked.ok) return linked
  const { forge, repo } = linked
  const base = await forge.getBranch(repo, run.baseBranch)
  if (!base.ok) return base
  if (base.branch) return ok({ made: false })
  const access = await forge.verifyAccess(repo)
  if (!access.ok) return access
  // Another branch can be missing in a repository that has commits.
  if (access.defaultBranch !== run.baseBranch) return ok({ made: false })
  const first = await forge.createFirstCommit(repo, {
    path: "README.md",
    text: `# ${repo.split("/").at(-1)}\n`,
    message: EMPTY_REPO.commit,
  })
  return first.ok ? ok({ made: true }) : first
}
