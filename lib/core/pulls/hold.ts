import { ok, type Result } from "@kaperkunde/next-kit"

import type { ForgeAdapter, RepoName } from "@/lib/core/contracts/forge"
import type { Db } from "@/lib/db"
import { HOLD } from "@/lib/strings/pulls"

import { DATABASES, databaseMoves, type DatabaseMove } from "./database"

/**
 * Why a pull request must not be merged as it is, however green: a step outside
 * the code comes first. Kaido sees one kind in the diff, the fixer can name any
 * (`PullRun.holdWhy`, untrusted). It holds until a person who was shown this
 * very reason merges anyway.
 */
export function holdReason(
  moves: DatabaseMove[],
  fixer: string | null | undefined,
): string | null {
  const seen = moves.length
    ? HOLD.database(
        moves.map(
          ({ database, from, to }) => `${DATABASES[database]} ${from} to ${to}`,
        ),
      )
    : null
  return seen || fixer ? HOLD.reason(seen, fixer ?? null) : null
}

/** As it is now, for whatever is about to merge it. */
export async function readHold(
  db: Db,
  { forge, repo }: { forge: ForgeAdapter; repo: RepoName },
  { repoId, number }: { repoId: string; number: number },
): Promise<Result<{ why: string | null }>> {
  const changed = await forge.readPullFiles(repo, number)
  if (!changed.ok) return changed
  // A later push does not take the step off: only a person does.
  const said = await db.pullRun.findFirst({
    where: { repoId, prNumber: number, holdWhy: { not: null } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { holdWhy: true },
  })
  return ok({ why: holdReason(databaseMoves(changed.files), said?.holdWhy) })
}
