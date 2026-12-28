import { z } from "zod"

import type { ForgeAdapter, RepoName } from "@/lib/core/contracts/forge"
import { getFixer } from "@/lib/core/fix/fixer"
import { pullRequestMerged } from "@/lib/core/fix/hooks"
import { wakeRepo } from "@/lib/core/fix/queue"
import { LISTENING } from "@/lib/core/fix/states"
import type { Db } from "@/lib/db"
import {
  Prisma,
  type PullRequestSnapshot,
  type Repo,
} from "@/lib/generated/prisma/client"
import { IN_MAIN } from "@/lib/strings/pulls"

import { sharedHead } from "./care"
import { fixClaim } from "./claims"
import { look } from "./look"
import { storedPulls, type StoredPull } from "./snapshot"
import { archive } from "./stop"
import { activeKey, movePull } from "./store"

/**
 * Work that reached the default branch outside Kaido. The forge itself only
 * settles pull requests into the branch that was pushed to: one into another
 * branch stays open with nothing left to merge. Kaido closes it and counts it
 * as merged.
 */

type Linked = { forge: ForgeAdapter; repo: RepoName }
type Main = { name: string; sha: string }
type Before = Pick<PullRequestSnapshot, "items" | "overtaken"> | null

/** Heads looked up in one read, each a request. The next read does the rest. */
const LOOKUPS_AT_ONCE = 30

/** The branches of the fix setup that are not the default one. */
const setupBranches = (
  repo: Pick<Repo, "fixingEnabled" | "baseBranch" | "targetBranch">,
  main: string,
) =>
  repo.fixingEnabled
    ? [...new Set([repo.baseBranch, repo.targetBranch])].filter(
        (name): name is string => name !== null && name !== main,
      )
    : []

/** Where the default branch is now. Null: not known, or nobody has to know. */
export async function readMain(
  { forge, repo: name }: Linked,
  repo: Repo,
  main: string | null,
  items: StoredPull[],
): Promise<Main | null> {
  if (
    !main ||
    (setupBranches(repo, main).length === 0 &&
      items.every((pull) => pull.base === main))
  ) {
    return null
  }
  const found = await forge.getBranch(name, main)
  return found.ok && found.branch ? { name: main, sha: found.branch.sha } : null
}

/**
 * The branches of the fix setup whose commits are all in the default branch,
 * while that has changes they lack. One that was just released has none to
 * catch up on. What cannot be read stays as it was.
 */
export async function overtakenBranches(
  { forge, repo: name }: Linked,
  repo: Repo,
  main: Main | null,
  before: Before,
): Promise<string[]> {
  const known = before?.overtaken ?? []
  if (!main) return known
  const out: string[] = []
  for (const branch of setupBranches(repo, main.name)) {
    const own = await forge.commitsSince(name, main.name, branch)
    if (own.ok && own.commits.length > 0) continue
    const newer = own.ok ? await forge.compare(name, branch, main.name) : own
    const overtaken = newer.ok
      ? newer.files.length > 0
      : newer.code === "TOO_LARGE"
        ? own.ok
        : known.includes(branch)
    if (overtaken) out.push(branch)
  }
  return out
}

export const overtakenSchema = z
  .object({ main: z.string(), branches: z.array(z.string()) })
  .nullable()
  .describe(
    "The base or target branches of the fix setup that the main branch holds and has gone beyond. Offer the person to switch them to main with update_fix_setup.",
  )

/** Those the fix setup still uses, for the screens. */
export function overtakenIn(
  repo: Pick<Repo, "fixingEnabled" | "baseBranch" | "targetBranch">,
  snapshot: Pick<PullRequestSnapshot, "mainBranch" | "overtaken"> | null,
): { main: string; branches: string[] } | null {
  const main = snapshot?.mainBranch
  if (!main) return null
  const branches = setupBranches(repo, main).filter((name) =>
    snapshot.overtaken.includes(name),
  )
  return branches.length > 0 ? { main, branches } : null
}

/**
 * Settles the open pull requests whose head is in the default branch by now,
 * and gives back the others. A head that was there from the start is left
 * alone: a release branch cut from main goes into another branch on purpose.
 * So only one that was seen missing from main counts, or a fix run's own.
 */
export async function settleInMain(
  db: Db,
  repo: Repo,
  linked: Linked,
  {
    items,
    main,
    before,
  }: { items: StoredPull[]; main: Main | null; before: Before },
  now: Date,
): Promise<StoredPull[]> {
  const known = new Map(
    storedPulls(before?.items).map((pull) => [pull.number, pull]),
  )
  let left = LOOKUPS_AT_ONCE
  const out: StoredPull[] = []
  for (const pull of items) {
    const last = known.get(pull.number)
    const was = last?.missingFrom ?? null
    /** Whatever becomes of this look, it was missing once. */
    const again = { ...pull, missingFrom: was === null ? null : "" }
    if (!main || !pull.headSha || pull.base === main.name) {
      out.push(again)
      continue
    }
    if (was === main.sha && last?.headSha === pull.headSha) {
      out.push({ ...pull, missingFrom: was })
      continue
    }
    if (left <= 0) {
      out.push(again)
      continue
    }
    left--
    const { forge, repo: name } = linked
    const missing = await forge.commitsSince(name, main.name, pull.headSha)
    if (
      missing.ok ? missing.commits.length > 0 : missing.code === "TOO_LARGE"
    ) {
      out.push({ ...pull, missingFrom: main.sha })
      continue
    }
    if (!missing.ok) {
      // A forge that refuses is not asked for the others too.
      if (missing.code !== "NOT_FOUND") left = 0
      out.push(again)
      continue
    }
    const counts =
      was !== null ||
      (await db.fixRun.count({
        where: { repoId: repo.id, prNumber: pull.number },
      })) > 0
    // A branch that others go into is no single change.
    const shared =
      pull.ownBranch &&
      sharedHead(pull.head, repo, {
        defaultBranch: main.name,
        pullRequests: items,
      })
    if (!counts || shared || !(await settleOne(db, repo, pull, main, now))) {
      out.push(again)
    }
  }
  return out
}

/** False: it stays open, for now or because somebody wants it so. */
async function settleOne(
  db: Db,
  repo: Repo,
  pull: StoredPull,
  main: Main,
  now: Date,
): Promise<boolean> {
  const { number } = pull
  const at = { repoId: repo.id, prNumber: number }
  // The list can be older than a push to it.
  const seen = await look(db, at)
  if (!seen.ok) return false
  const { pr, linked, sha } = seen
  if (pr.state === "closed" || sha !== pull.headSha || pr.base !== pull.base) {
    return false
  }
  const standing = await linked.forge.readPullStanding(linked.repo, number)
  if (!standing.ok || standing.reopened) return false
  // A fix run on that branch that does not know of the pull request yet.
  const claimed = await fixClaim(db, repo.id, { number, head: pr.head })
  if (claimed && claimed.prNumber !== number) return false

  // Before the close: a run that finds it closed takes it for turned down.
  const outcome = IN_MAIN.outcome(main.name)
  const run = await db.pullRun.findUnique({
    where: { activeKey: activeKey(repo.id, number) },
  })
  if (run) {
    if (run.state === "merging") return false
    const done = await movePull(
      db,
      run,
      {
        state: "merged",
        outcome,
        blockedOn: null,
        error: null,
        ask: Prisma.DbNull,
      },
      now,
      "Merged",
      IN_MAIN.detail,
    )
    // It moved on a moment ago: the next read looks again.
    if (!done) return false
    if (done.sessionId) {
      await getFixer().stop(done.sessionId)
      await archive(done)
    }
  }
  const working = await db.fixRun.findMany({
    where: { ...at, state: { in: LISTENING }, sessionId: { not: null } },
    select: { sessionId: true },
  })
  for (const { sessionId } of working) await getFixer().stop(sessionId!)
  await pullRequestMerged(db, { ...at, outcome })
  await wakeRepo(db, repo.id, "pull request in main")

  const closed = await linked.forge.closePullRequest(linked.repo, number)
  // The next read tries again.
  if (!closed.ok) return false
  // Without it the pull request is closed all the same.
  await linked.forge.commentOnIssue(linked.repo, number, IN_MAIN.comment)
  return true
}
