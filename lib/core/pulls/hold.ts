import { ok, type Result } from "@kaperkunde/next-kit"

import type {
  ForgeAdapter,
  ForgeFileChange,
  RepoName,
} from "@/lib/core/contracts/forge"
import type { Db } from "@/lib/db"
import { HOLD } from "@/lib/strings/pulls"

import { ciFiles } from "./block"
import { DATABASES, databaseMoves, type DatabaseMove } from "./database"
import { lastSaid, type Said } from "./opinion"

/**
 * Why a pull request must not be merged as it is, however green: a step outside
 * the code comes first, or it has no use any more. Kaido sees one kind of step
 * in the diff, the fixer (`PullRun.holdWhy`) and Kaido's opinion can name any;
 * both are untrusted. It holds until a person who was shown this very reason
 * merges anyway. An opinion on an older commit holds until there is a new one;
 * where none could be made, only a step does.
 */
export function holdReason(
  moves: DatabaseMove[],
  fixer: string | null | undefined,
  opinion: Said | null,
): string | null {
  const seen = moves.length
    ? HOLD.database(
        moves.map(
          ({ database, from, to }) => `${DATABASES[database]} ${from} to ${to}`,
        ),
      )
    : null
  if (seen || fixer) return HOLD.reason(seen, fixer ?? null)
  if (opinion?.verdict === "step") return HOLD.step(opinion.step ?? "")
  return opinion?.verdict === "close" ? HOLD.close(opinion.summary ?? "") : null
}

/** A step outside the code, and whether it is done, where somebody asked so. */
export type Step = {
  text: string
  question: string | null
  /** What the question does not have. */
  more: string | null
}

/** The step that `holdReason` holds it for, for the card. */
export function stepOf(
  moves: DatabaseMove[],
  fixer: string | null | undefined,
  opinion: Said | null,
): Step | null {
  const to = moves.map((move) => `${DATABASES[move.database]} ${move.to}`)
  if (to.length > 0) {
    return { text: "", question: HOLD.dataMoved(to), more: fixer ?? null }
  }
  if (fixer) return { text: fixer, question: null, more: null }
  return opinion?.verdict === "step"
    ? {
        text: opinion.step ?? "",
        question: opinion.question ?? null,
        more: null,
      }
    : null
}

/**
 * As it is now, for whatever is about to merge it, with the files it changes
 * that run the checks (./block).
 */
export async function readHold(
  db: Db,
  { forge, repo }: { forge: ForgeAdapter; repo: RepoName },
  { repoId, number, head }: { repoId: string; number: number; head: string },
): Promise<
  Result<{
    why: string | null
    /** The same, where a step outside the code is all it waits for by now. */
    step: string | null
    ciFiles: string[]
    files: ForgeFileChange[]
  }>
> {
  const changed = await forge.readPullFiles(repo, number)
  if (!changed.ok) return changed
  // A later push does not take the step off: only a person does.
  const said = await db.pullRun.findFirst({
    where: { repoId, prNumber: number, holdWhy: { not: null } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { holdWhy: true },
  })
  const opinions = await db.pullOpinion.findMany({
    where: { repoId, prNumber: number, verdict: { not: null } },
  })
  const moves = databaseMoves(changed.files)
  // One on an older commit may be gone before a session is done.
  const here = opinions.find(
    (row) => row.headSha === head && row.verdict === "step",
  )
  return ok({
    ciFiles: ciFiles(changed.files),
    files: changed.files,
    why: holdReason(moves, said?.holdWhy, lastSaid(opinions, head)),
    step: holdReason(moves, said?.holdWhy, here ?? null),
  })
}
