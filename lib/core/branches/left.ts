import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { UNFINISHED_STATES } from "@/lib/core/fix/states"
import { forgeFor } from "@/lib/core/forge"
import { githubHost } from "@/lib/core/forge/github/app"
import { parseRepoName } from "@/lib/core/forge/repo-name"
import { markPullsStale } from "@/lib/core/pulls/read"
import { clean } from "@/lib/core/pulls/snapshot"
import type { Db } from "@/lib/db"
import type { BranchRead, Repo } from "@/lib/generated/prisma/client"
import { LEFT_BRANCHES } from "@/lib/strings/branches"

/**
 * Branches that a session pushed, in Kaido or anywhere else, and that never got
 * a pull request: nothing picks those up. They are listed for a person, who
 * opens one or leaves the branch as it is. Kaido deletes none of them, as all
 * have commits that are nowhere else.
 */

const HOUR = 60 * 60_000
const FRESH_MS = 6 * HOUR
/** After a failed read. */
const ERROR_MS = HOUR
/** A session may still be at work on a younger one. */
const QUIET_MS = 24 * HOUR
const PER_TICK = 3

/** How Claude Code and Codex name the branches they push to. */
const OF_SESSION = /^(claude\/.+|codex\/.+|work)$/

/** When the next read is due is counted from the last try. */
function isDue(read: BranchRead | null, now: Date): boolean {
  if (!read?.triedAt) return true
  return +now - +read.triedAt >= (read.error ? ERROR_MS : FRESH_MS)
}

/** Those a fix is at, and failing tests that wait for theirs. */
async function namesInUse(db: Db, repoId: string): Promise<Set<string | null>> {
  const runs = await db.fixRun.findMany({
    where: {
      repoId,
      OR: [
        { state: { in: UNFINISHED_STATES } },
        { testBranch: { not: null }, issue: { status: { not: "closed" } } },
      ],
    },
    select: { state: true, branch: true, testBranch: true },
  })
  return new Set(
    runs.flatMap((run) => [
      run.testBranch,
      ...(UNFINISHED_STATES.includes(run.state) ? [run.branch] : []),
    ]),
  )
}

async function readRepo(db: Db, repo: Repo, now: Date): Promise<void> {
  const repoId = repo.id
  const answered = (data: { readAt?: Date; error: string | null }) =>
    db.branchRead.update({ where: { repoId }, data })
  const linked = await forgeFor(db, repoId)
  const listed = linked.ok
    ? await linked.forge.listBranches(linked.repo)
    : linked
  if (!linked.ok || !listed.ok) {
    await answered({ error: listed.ok ? null : listed.message })
    return
  }
  const used = await namesInUse(db, repoId)
  const found = listed.branches.filter(
    (branch) =>
      OF_SESSION.test(branch.name) &&
      !branch.inPull &&
      !used.has(branch.name) &&
      +now - +branch.committedAt >= QUIET_MS,
  )
  const bases = [...new Set([repo.baseBranch, repo.targetBranch])].filter(
    (name) => name !== null,
  )
  const left: string[] = []
  for (const { name, sha, headline, committedAt } of found) {
    let merged = false
    for (const base of bases) {
      const own = await linked.forge.commitsSince(linked.repo, base, sha)
      // No such base, or too many to list: then not all of it is there.
      if (!own.ok && own.code !== "NOT_FOUND" && own.code !== "TOO_LARGE") {
        await answered({ error: own.message })
        return
      }
      if (own.ok && own.commits.length === 0) {
        merged = true
        break
      }
    }
    // All of it is there already: nothing to decide.
    if (merged) continue
    left.push(name)
    const key = { repoId, name }
    // Something new was pushed since a person left it.
    await db.leftBranch.updateMany({
      where: { ...key, sha: { not: sha } },
      data: { keptAt: null, keptBy: null },
    })
    const data = { sha, headline: clean(headline, 200), committedAt }
    await db.leftBranch.upsert({
      where: { repoId_name: key },
      create: { ...key, ...data },
      update: data,
    })
  }
  // Where the list was cut off, what is not in it may still be there.
  if (!listed.truncated) {
    await db.leftBranch.deleteMany({ where: { repoId, name: { notIn: left } } })
  }
  await answered({
    readAt: now,
    error: listed.truncated ? LEFT_BRANCHES.truncated : null,
  })
}

/** Reads the branches of what is due, the longest waiting first. */
export async function readLeftBranches(db: Db, now: Date): Promise<number> {
  const repos = await db.repo.findMany({
    where: { connection: { provider: "github" } },
    include: { branchRead: true },
  })
  const tried = (repo: (typeof repos)[number]) =>
    repo.branchRead?.triedAt?.getTime() ?? 0
  const due = repos
    .filter((repo) => isDue(repo.branchRead, now))
    .sort((a, b) => tried(a) - tried(b))
    .slice(0, PER_TICK)
  for (const repo of due) {
    await db.branchRead.upsert({
      where: { repoId: repo.id },
      create: { repoId: repo.id, triedAt: now },
      update: { triedAt: now },
    })
    try {
      await readRepo(db, repo, now)
    } catch (error) {
      // Only the class of error: a message may carry a name.
      console.error(
        "[branches] read failed",
        error instanceof Error ? error.name : "error",
      )
      await db.branchRead.updateMany({
        where: { repoId: repo.id },
        data: { error: LEFT_BRANCHES.unreadable },
      })
    }
  }
  return due.length
}

/** From what is stored alone. */
export async function listLeftBranches(
  db: Db,
  orgId: string,
  { kept }: { kept: boolean },
) {
  const [repos, app] = await Promise.all([
    db.repo.findMany({
      where: { orgId, connection: { provider: "github" } },
      orderBy: { fullName: "asc" },
      include: {
        branchRead: true,
        leftBranches: {
          where: kept ? {} : { keptAt: null },
          orderBy: [{ committedAt: "desc" }, { name: "asc" }],
        },
      },
    }),
    db.githubApp.findUnique({ where: { id: "install" } }),
  ])
  const rows = repos.flatMap((repo) => repo.leftBranches)
  const names = rows.map((row) => row.name)
  const runs = await db.fixRun.findMany({
    where: {
      repoId: { in: repos.map((repo) => repo.id) },
      OR: [{ branch: { in: names } }, { testBranch: { in: names } }],
    },
    orderBy: { createdAt: "asc" },
    select: {
      repoId: true,
      branch: true,
      testBranch: true,
      issue: { select: { number: true } },
    },
  })
  const issues = new Map(
    runs.flatMap(({ repoId, branch, testBranch, issue }) =>
      [branch, testBranch].map((name) => [`${repoId}:${name}`, issue.number]),
    ),
  )
  const { web } = githubHost(app?.htmlUrl)
  return {
    left: rows.filter((row) => !row.keptAt).length,
    repositories: repos
      .filter((repo) => repo.leftBranches.length > 0 || repo.branchRead?.error)
      .map((repo) => {
        const name = parseRepoName(repo.fullName)
        return {
          id: repo.id,
          fullName: repo.fullName,
          base: repo.baseBranch,
          readAt: repo.branchRead?.readAt?.toISOString() ?? null,
          error: repo.branchRead?.error ?? null,
          branches: repo.leftBranches.map((row) => ({
            id: row.id,
            name: row.name,
            head: row.sha,
            headline: row.headline,
            committedAt: row.committedAt.toISOString(),
            issueNumber: issues.get(`${repo.id}:${row.name}`) ?? null,
            keptBy: row.keptAt ? row.keptBy : null,
            url:
              name &&
              `${web}/${name}/compare/${[repo.baseBranch, row.name]
                .map((ref) => ref.split("/").map(encodeURIComponent).join("/"))
                .join("...")}`,
          })),
        }
      }),
  }
}

type Choice = { orgId: string; id: string; head: string; now: Date }

const chosen = (db: Db, { orgId, id }: Choice) =>
  db.leftBranch.findFirst({
    where: { id, repo: { orgId } },
    include: { repo: true },
  })

/** A person leaves it as it is: off the list until it is pushed to again. */
export async function keepBranch(
  db: Db,
  input: Choice & { by: string },
): Promise<Result<{ name: string }>> {
  const row = await chosen(db, input)
  if (!row) return fail("NOT_FOUND", LEFT_BRANCHES.gone)
  const { count } = await db.leftBranch.updateMany({
    where: { id: row.id, sha: input.head },
    data: { keptAt: input.now, keptBy: input.by },
  })
  return count === 1
    ? ok({ name: row.name })
    : fail("CONFLICT", LEFT_BRANCHES.changed)
}

/** From then on it is on the list of pull requests, like any other. */
export async function openForBranch(
  db: Db,
  input: Choice,
): Promise<Result<{ repoId: string; number: number; url: string }>> {
  const row = await chosen(db, input)
  if (!row) return fail("NOT_FOUND", LEFT_BRANCHES.gone)
  const { repoId, name, repo } = row
  const linked = await forgeFor(db, repoId)
  if (!linked.ok) return linked
  const found = await linked.forge.getBranch(linked.repo, name)
  if (!found.ok) return found
  if (!found.branch) {
    await db.leftBranch.deleteMany({ where: { id: row.id } })
    return fail("NOT_FOUND", LEFT_BRANCHES.gone)
  }
  if (row.sha !== input.head || found.branch.sha !== input.head) {
    return fail("CONFLICT", LEFT_BRANCHES.changed)
  }
  const there = await linked.forge.findPullRequest(linked.repo, name)
  if (!there.ok) return there
  const open = there.pullRequest?.state === "open" ? there.pullRequest : null
  const opened = open
    ? ok({ pullRequest: open })
    : await linked.forge.openPullRequest(linked.repo, {
        head: name,
        base: repo.baseBranch,
        title: row.headline || name,
        body: LEFT_BRANCHES.body,
      })
  if (!opened.ok) return opened
  await db.leftBranch.deleteMany({ where: { id: row.id } })
  await markPullsStale(db, repoId, input.now)
  const { number, url } = opened.pullRequest
  return ok({ repoId, number, url })
}
