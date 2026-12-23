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

/** The account that Claude Code's cloud sessions commit and sign as. */
const SESSION_ACCOUNT = "claude"
/** GitHub's own, for what an App merges through its API. */
const FORGE_ACCOUNT = "web-flow"
const SESSION =
  /^Claude-Session: https:\/\/claude\.ai\/code\/session_(\w+)\s*$/gm

/** Commits the forge signed for Kaido's App. */
const byApp = (commit: ForgeCommit, slug: string | undefined) =>
  slug !== undefined &&
  commit.author?.toLowerCase() === `${slug.toLowerCase()}[bot]` &&
  commit.committer === FORGE_ACCOUNT

/** The session a commit says it is from: other people have some too. */
const sessionOf = (commit: ForgeCommit) =>
  commit.author === SESSION_ACCOUNT && commit.committer === SESSION_ACCOUNT
    ? ([...commit.message.matchAll(SESSION)].at(-1)?.[1] ?? null)
    : null

export async function onlyOurs(
  db: Db,
  { forge, repo }: { forge: ForgeAdapter; repo: RepoName },
  {
    repoId,
    base,
    from,
    to,
  }: { repoId: string; base: string; from: string; to: string },
): Promise<Result<{ ours: boolean }, CompareErrorCode>> {
  const [since, beyond] = await Promise.all([
    forge.commitsSince(repo, from, to),
    forge.commitsSince(repo, base, to),
  ])
  if (!since.ok) return since
  if (!beyond.ok) return beyond
  // What a merge of the base branch brought in was merged there already.
  const own = new Set(beyond.commits.map((commit) => commit.sha))
  const added = since.commits.filter((commit) => own.has(commit.sha))
  // It moved without a new commit: somebody set it back.
  if (added.length === 0) return ok({ ours: false })
  const app = await db.githubApp.findUnique({
    where: { id: "install" },
    select: { slug: true },
  })
  const rest = added.filter((commit) => !byApp(commit, app?.slug))
  const sessions = new Set(rest.map(sessionOf))
  if (sessions.has(null) || !added.every((commit) => commit.verified)) {
    return ok({ ours: false })
  }
  for (const id of sessions) {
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
