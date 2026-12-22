import { ok, type Result } from "@kaperkunde/next-kit"

import type { Db } from "@/lib/db"

import { forgeFor } from "./adapters"
import { handleForgeIssue, type InletRepo } from "./inlet"

/** Reading a repository's issues, for when a webhook is missing or late. */

const OVERLAP_MS = 2 * 60_000

export async function syncRepo(
  db: Db,
  repo: InletRepo,
  now: Date,
): Promise<Result<{ read: number }>> {
  // No app uses it: nothing to pull until one does.
  if ((await db.appRepo.count({ where: { repoId: repo.id } })) === 0) {
    return ok({ read: 0 })
  }
  const found = await forgeFor(db, repo.id)
  // Issues from before the repository was linked stay where they are.
  const since = repo.syncedAt
    ? new Date(repo.syncedAt.getTime() - OVERLAP_MS)
    : repo.createdAt
  const listed = found.ok
    ? await found.forge.listIssues(found.repo, since)
    : found
  if (!listed.ok) {
    await db.repo.update({
      where: { id: repo.id },
      data: { syncState: "error", syncError: listed.message },
    })
    return listed
  }
  for (const issue of listed.issues) {
    await handleForgeIssue(db, repo, "polled", issue, now)
  }
  await db.repo.update({
    where: { id: repo.id },
    data: {
      syncedAt: now,
      syncState: repo.webhookExternalId ? "webhook" : "polling",
      // A missing webhook stays explained.
      ...(repo.syncState === "error" ? { syncError: null } : {}),
    },
  })
  return ok({ read: listed.issues.length })
}
