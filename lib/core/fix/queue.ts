import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { QueuedFix, QueueFixInput } from "@/lib/core/contracts/seams"
import { nextFixRunNumber } from "@/lib/core/counters"
import type { Db } from "@/lib/db"

/** Adds a run to a repository's queue. */
export async function queueFixRun(
  db: Db,
  input: QueueFixInput,
): Promise<Result<QueuedFix>> {
  // TODO(seam:fixer): refuse repositories with fixing off and enqueue the
  // repository's job (lib/core/jobs.ts, scope = repoId).
  const issue = await db.issue.findUnique({ where: { id: input.issueId } })
  const repo = await db.repo.findFirst({
    where: { id: input.repoId, appId: issue?.appId ?? "" },
  })
  if (!issue || !repo) {
    return fail("NOT_FOUND", "That issue or repository does not exist.")
  }
  const fixRun = await db.$transaction(async (tx) =>
    tx.fixRun.create({
      data: {
        orgId: issue.orgId,
        number: await nextFixRunNumber(tx, issue.orgId),
        issueId: issue.id,
        repoId: repo.id,
        verdictId: input.verdictId ?? null,
        strategy: repo.strategy,
        baseBranch: repo.baseBranch,
        targetBranch: repo.targetBranch,
      },
    }),
  )
  return ok({ fixRun })
}
