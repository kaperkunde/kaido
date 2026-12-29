import { usedBy } from "@/lib/core/repos/links"
import { forgeFor } from "@/lib/core/forge"
import type { AskRegistry, NpmVersion } from "@/lib/core/repos/npm"
import { lookUp } from "@/lib/core/repos/reads"
import type { Db } from "@/lib/db"
import type { FixRun, Issue, Repo } from "@/lib/generated/prisma/client"
import { RELEASE } from "@/lib/strings/findings"

import { move, timelineOf } from "./store"

/**
 * A run that waits for an issue because it needs a released package. Merged is
 * not enough for it: the wait ends once the npm registry has a version from
 * after the merge. The session names the package, and that counts only where a
 * public repository that the change can be in has it, so nothing private is
 * asked for and a wrong name is not waited for. Then the wait ends with the
 * issue, as without a name.
 */

/** Between two looks at the registry. */
const LOOK_EVERY_MS = 5 * 60_000

type Source = { repoId: string; since: Date }

const manifestOnly = (path: string) => !/(?:^|\/)package\.json$/.test(path)

/** Whether a public repository has the package. Null: it cannot be told now. */
async function hasPackage(
  db: Db,
  repo: Repo,
  name: string,
): Promise<boolean | null> {
  if (repo.private !== false) return false
  // It may have been made private since.
  const now = await lookUp(db, repo.orgId, [repo.fullName])
  if (!now.ok) return null
  if (now.seen.get(repo.fullName.toLowerCase())?.private !== false) return false
  const linked = await forgeFor(db, repo.id)
  if (!linked.ok) return null
  const read = await linked.forge.searchFiles(linked.repo, {
    branch: repo.baseBranch,
    texts: [`"name": "${name}"`],
    skip: manifestOnly,
  })
  if (read.ok) return read.found[0]!.length > 0
  return ["TOO_LARGE", "NOT_FOUND", "INVALID"].includes(read.code)
    ? false
    : null
}

/** When the forge merged it, as Kaido may have heard of it much later. */
async function mergedAt(db: Db, run: FixRun): Promise<Date | null> {
  const heard = run.finishedAt ?? run.updatedAt
  if (!run.prNumber) return heard
  const linked = await forgeFor(db, run.repoId)
  const found = linked.ok
    ? await linked.forge.getPullRequest(linked.repo, run.prNumber)
    : linked
  if (found.ok) return found.pullRequest.mergedAt ?? heard
  return found.code === "NOT_FOUND" ? heard : null
}

/**
 * When a person merged what a run of the issue made in this repository, though
 * the run was over or did not hear of it. "none": Kaido knows of no such merge.
 * Null: it cannot be told now.
 */
async function mergedByPerson(
  db: Db,
  issue: Issue,
  repo: Repo,
): Promise<Date | "none" | null> {
  const runs = await db.fixRun.findMany({
    where: {
      issueId: issue.id,
      repoId: repo.id,
      reproduceOnly: false,
      OR: [{ prNumber: { not: null } }, { branch: { not: null } }],
    },
    orderBy: { number: "desc" },
  })
  if (runs.length === 0) return "none"
  const linked = await forgeFor(db, repo.id)
  if (!linked.ok) return null
  const { forge, repo: name } = linked
  for (const run of runs) {
    let number = run.prNumber
    if (number === null) {
      // The person opened the pull request from its branch.
      const found = await forge.findPullRequest(name, run.branch!)
      if (!found.ok && found.code !== "NOT_FOUND") return null
      const pull = found.ok ? found.pullRequest : null
      const into = [run.baseBranch, run.targetBranch]
      if (!pull?.merged || !into.includes(pull.base)) continue
      number = pull.number
    }
    const found = await forge.getPullRequest(name, number)
    if (!found.ok && found.code !== "NOT_FOUND") return null
    const at =
      found.ok && found.pullRequest.merged && found.pullRequest.mergedAt
    // One from before the issue was opened again did not solve it.
    if (at && !(issue.openedAt && at < issue.openedAt)) return at
  }
  return "none"
}

/**
 * Where the package is from, and since when a version can have the change.
 * "none": nothing says so. Null: ask again later.
 */
async function sourceOf(
  db: Db,
  run: FixRun,
  issue: Issue,
  name: string,
): Promise<Source | "none" | null> {
  const merged = await db.fixRun.findMany({
    where: { issueId: issue.id, state: "merged" },
    orderBy: { number: "desc" },
    include: { repo: true },
  })
  // Solved by a person, and nobody says when it was merged: it was missing when
  // the run began to wait, unless the issue was closed by then: that counts.
  const byPerson = [run.waitingSince, issue.closedAt]
    .filter((at) => at !== null)
    .sort((a, b) => +a - +b)[0]
  const rows =
    merged.length > 0
      ? merged.map(({ repo, ...fix }) => ({ repo, fix }))
      : (await db.repo.findMany({ where: usedBy(issue.appId) })).map(
          (repo) => ({ repo, fix: null }),
        )
  let silent = false
  for (const { repo, fix } of rows) {
    const has = await hasPackage(db, repo, name)
    if (has === null) silent = true
    if (!has) continue
    const at = fix
      ? await mergedAt(db, fix)
      : await mergedByPerson(db, issue, repo)
    const since = at === "none" ? (byPerson ?? null) : at
    return since && { repoId: repo.id, since }
  }
  return silent ? null : "none"
}

export type Released = { package: string } & Pick<NpmVersion, "version">

/**
 * Whether a wait of the run ended with this version. One whose publish was under
 * way at the merge is newer and lacks the change: its session waits once more.
 */
const wasTold = (run: FixRun, name: string, version: string) =>
  timelineOf(run).some(
    ({ release }) => release?.package === name && release.version === version,
  )

/**
 * Looks for the version that a run waits for, now that `issue` is solved.
 * "none": there is none to wait for.
 */
export async function releaseFor(
  db: Db,
  run: FixRun,
  issue: Issue,
  now: Date,
  ask: AskRegistry,
): Promise<{ run: FixRun; found: Released | "none" | null }> {
  const name = run.waitPackage
  if (!name) return { run, found: "none" }
  const looked = run.updatedAt > (run.waitingSince ?? now)
  if (looked && +now - +run.updatedAt < LOOK_EVERY_MS) {
    return { run, found: null }
  }
  let waiting = run
  if (!run.releaseSince) {
    const source = await sourceOf(db, run, issue, name)
    if (source === "none") return { run, found: "none" }
    const noted = await move(
      db,
      run,
      source
        ? { releaseSince: source.since, releaseRepoId: source.repoId }
        : {},
      now,
      ...(source ? [RELEASE.waits(name), RELEASE.waitsFor] : []),
    )
    if (!noted?.releaseSince) return { run: noted ?? run, found: null }
    waiting = noted
  }
  const latest = await ask(name)
  // The next pass asks, and does not count this one as a look.
  if (latest === "later") return { run: waiting, found: null }
  if (
    latest &&
    latest.publishedAt > waiting.releaseSince! &&
    !wasTold(waiting, name, latest.version)
  ) {
    return { run: waiting, found: { package: name, version: latest.version } }
  }
  return { run: (await move(db, waiting, {}, now)) ?? waiting, found: null }
}

/** The package whose version alone a run waits for, or null. */
export const packageWaitedFor = (
  run: Pick<FixRun, "waitPackage" | "releaseSince"> & {
    waitingForIssue: { status: Issue["status"] } | null
  },
): string | null =>
  run.waitingForIssue?.status === "closed" && run.releaseSince
    ? run.waitPackage
    : null
