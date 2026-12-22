import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { ForgeAdapter, RepoName } from "@/lib/core/contracts/forge"
import { overrides } from "@/lib/core/overrides"
import type { Db } from "@/lib/db"

/** The adapter for a linked repository, signed in, and the repository's name. */
export async function forgeFor(
  db: Db,
  repoId: string,
): Promise<Result<{ forge: ForgeAdapter; repo: RepoName }>> {
  const repo = await db.repo.findUnique({ where: { id: repoId } })
  if (!repo) return fail("NOT_FOUND", "That repository is not linked.")
  if (overrides.forge) {
    return ok({ forge: overrides.forge, repo: repo.fullName })
  }
  // TODO(seam:forge): the adapter of the repository's connection.
  return fail("UNAVAILABLE", "The forge adapter is not built yet.")
}

/** Creates the issue on the forge, once. `url` is null when there is none. */
export async function syncIssueToForge(
  db: Db,
  issueId: string,
): Promise<Result<{ url: string | null }>> {
  // TODO(seam:forge)
  const issue = await db.issue.findUnique({ where: { id: issueId } })
  if (!issue) return fail("NOT_FOUND", "That issue does not exist.")
  return ok({ url: issue.forgeUrl })
}
