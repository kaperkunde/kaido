import { ok, type Result } from "@kaperkunde/next-kit"

import type {
  CompareErrorCode,
  ForgeAdapter,
  ForgeCommit,
  RepoName,
} from "@/lib/core/contracts/forge"
import type { Db } from "@/lib/db"

/**
 * Whether what came onto a branch since a commit is all Kaido's own. A branch
 * is open to the whole team, so its newest commit alone does not say.
 */

type Failed = Extract<
  Awaited<ReturnType<ForgeAdapter["commitsSince"]>>,
  { ok: false }
>

/** The account that Claude Code's cloud sessions commit and sign as. */
const SESSION_ACCOUNT = "claude"
/** GitHub's own, for what an App merges through its API. */
export const FORGE_ACCOUNT = "web-flow"
const SESSION =
  /^Claude-Session: https:\/\/claude\.ai\/code\/session_(\w+)\s*$/gm

/** Commits the forge signed for Kaido's App. */
const byApp = (commit: ForgeCommit, slug: string | undefined) =>
  slug !== undefined &&
  commit.author?.toLowerCase() === `${slug.toLowerCase()}[bot]` &&
  commit.committer === FORGE_ACCOUNT

const bySession = (commit: ForgeCommit) =>
  commit.author === SESSION_ACCOUNT && commit.committer === SESSION_ACCOUNT

/** The session a commit says it is from: other people have some too. */
const sessionOf = (commit: ForgeCommit) =>
  [...commit.message.matchAll(SESSION)].at(-1)?.[1] ?? null

/**
 * `from`: the commit that was known. Null: none was.
 * `turn`: a session just ended its turn, so a commit that names no session is
 * taken for its own; not all do. In a run's first turn, a commit may also name
 * one that the run had before and that is not stored any more.
 */
export async function onlyOurs(
  db: Db,
  { forge, repo }: { forge: ForgeAdapter; repo: RepoName },
  {
    repoId,
    bases,
    from,
    to,
    turn,
    sessionId,
  }: {
    repoId: string
    /** What a merge of one of these brought in was merged there already. */
    bases: string[]
    from: string | null
    to: string
    turn?: "first" | "later"
    sessionId?: string | null
  },
): Promise<Result<{ ours: boolean; unsigned?: boolean }, CompareErrorCode>> {
  const read = await Promise.all(
    [...new Set(from === null ? bases : [from, ...bases])].map((start) =>
      forge.commitsSince(repo, start, to),
    ),
  )
  let added: ForgeCommit[] | null = null
  for (const beyond of read) {
    if (!beyond.ok) {
      // One of them can be too far behind to list. Without it more is looked
      // at, never less.
      if (beyond.code === "TOO_LARGE" || beyond.code === "NOT_FOUND") continue
      return beyond
    }
    const own = new Set(beyond.commits.map((commit) => commit.sha))
    added = (added ?? beyond.commits).filter((commit) => own.has(commit.sha))
  }
  if (!added) return read.find((beyond) => !beyond.ok) as Failed
  // It moved without a new commit: somebody set it back.
  if (added.length === 0) return ok({ ours: false })
  const app = await db.githubApp.findUnique({
    where: { id: "install" },
    select: { slug: true },
  })
  const written = added.filter((commit) => !byApp(commit, app?.slug))
  // An unsigned identity is only a reason to ask the same session to
  // check its work. It can never establish ownership for merging.
  if (!added.every((commit) => commit.verified)) {
    const unsigned =
      turn &&
      sessionId &&
      added.every((c) => {
        if (c.verified && byApp(c, app?.slug)) return true
        const id = sessionOf(c)
        return (
          bySession(c) &&
          (c.verified || c.unsigned) &&
          (!id || sessionId === `session_${id}` || sessionId === `cse_${id}`)
        )
      })
    return ok(unsigned ? { ours: false, unsigned: true } : { ours: false })
  }
  if (
    !written.every(bySession) ||
    (!turn && written.some((commit) => sessionOf(commit) === null))
  ) {
    return ok({ ours: false })
  }
  const named =
    turn === "first" ? [] : written.flatMap((c) => sessionOf(c) ?? [])
  for (const id of new Set(named)) {
    // The same id goes by two prefixes.
    const where = {
      repoId,
      sessionId: { in: [`session_${id}`, `cse_${id}`] },
    }
    const known =
      (await db.fixRun.count({ where })) + (await db.pullRun.count({ where }))
    if (known === 0) return ok({ ours: false })
  }
  return ok({ ours: true })
}
