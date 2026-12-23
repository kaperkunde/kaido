import { IN_USE } from "@/lib/core/apps/live"
import { kaidoJobs } from "@/lib/core/jobs"
import { appsUsing } from "@/lib/core/repos/links"
import type { Db } from "@/lib/db"
import { forgeCopy } from "@/lib/strings/forge"

import { forgeFor } from "./adapters"
import { handleForgeIssue } from "./inlet"

/**
 * The first import: every open issue of a repository an app starts to use. It
 * runs as a job, goes on where it stopped, and is done only once every issue
 * was looked at. It tells nobody and writes nothing on the forge.
 */

export const IMPORT_SCOPE = "import:"
/** Issues taken in one pass, so that a pass stays within its time. */
const BATCH = 100
/** How long a failed import waits before the next try. */
const RETRY_MS = 5 * 60_000

export async function queueImport(db: Db, repoId: string): Promise<void> {
  await kaidoJobs(db).enqueue({
    scope: `${IMPORT_SCOPE}${repoId}`,
    source: "import",
    reason: "first import",
  })
}

/** Asks for every import that is due: new, interrupted or failed a while ago. */
export async function queuePendingImports(db: Db, now: Date): Promise<number> {
  const repos = await db.repo.findMany({
    where: {
      importedAt: null,
      pullIssues: true,
      ...IN_USE,
      OR: [
        { importError: null },
        { importTriedAt: { lte: new Date(now.getTime() - RETRY_MS) } },
      ],
    },
    select: { id: true },
  })
  for (const { id } of repos) await queueImport(db, id)
  return repos.length
}

const find = (db: Db, id: string) =>
  db.repo.findUnique({
    where: { id },
    include: { connection: { select: { provider: true } } },
  })

export async function importRepo(
  db: Db,
  repoId: string,
  now: Date,
): Promise<string> {
  const repo = await find(db, repoId)
  if (!repo || repo.importedAt || !repo.pullIssues) return "nothing to import"
  if ((await appsUsing(db, repoId)).length === 0) return "nothing to import"

  const note = (data: { importedAt?: Date; importError: string | null }) =>
    db.repo.updateMany({
      where: { id: repoId },
      data: { ...data, importTriedAt: now },
    })
  try {
    const found = await forgeFor(db, repoId)
    const listed = found.ok
      ? await found.forge.listIssues(found.repo, undefined, "open")
      : found
    if (!listed.ok) {
      await note({ importError: forgeCopy.importFailed(listed.message) })
      return "failed"
    }
    let taken = 0
    for (const issue of listed.issues) {
      // Switched off meanwhile: the rest stays there.
      if (!(await find(db, repoId))?.pullIssues) return "stopped"
      const result = await handleForgeIssue(db, repo, "polled", issue, now, {
        imported: true,
      })
      if (result !== "ingested") continue
      if (++taken === BATCH) {
        await queueImport(db, repoId)
        return `${taken} so far`
      }
    }
    await note({
      importedAt: now,
      importError: listed.truncated ? forgeCopy.importCut : null,
    })
    return `${taken} imported`
  } catch (error) {
    // Only the class of error: a message may carry issue text.
    console.error(
      "[import] stopped",
      error instanceof Error ? error.name : "error",
    )
    await note({
      importError: forgeCopy.importFailed("Kaido tries again shortly."),
    })
    return "failed"
  }
}
