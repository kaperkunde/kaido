import { z } from "zod"

import type { ForgeAdapter, RepoName } from "@/lib/core/contracts/forge"
import { getFixer } from "@/lib/core/fix/fixer"
import { wakeRepo } from "@/lib/core/fix/queue"
import { settle } from "@/lib/core/fix/settle"
import {
  CLOSED_UNMERGED,
  isFinal,
  LISTENING,
  UNFINISHED_STATES,
} from "@/lib/core/fix/states"
import { move, timelineOf } from "@/lib/core/fix/store"
import { withIssueLock } from "@/lib/core/issues/lock"
import type { Db } from "@/lib/db"
import {
  Prisma,
  type FixRun,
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
 * branch stays open. Kaido closes its fixer's own where the fix setup's branch
 * was taken over by main, and counts it as merged. Of all others it only says so.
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
 * Closes the open pull requests that main has made useless, and gives back the
 * others, with `inMain` where their head is in main all the same: whether the
 * branch they go into still needs them is for a person to say.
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
    // About this very head: a branch that was reset to main has another one.
    const seen = known.get(pull.number)
    const last = seen?.headSha === pull.headSha ? seen : undefined
    const was = last?.missingFrom ?? null
    /** Whatever becomes of this look, it was missing once. */
    const again = { ...pull, missingFrom: was === null ? null : "" }
    if (
      !main ||
      !pull.headSha ||
      pull.base === main.name ||
      // Main itself, on its way into another branch.
      (pull.ownBranch && pull.head === main.name)
    ) {
      out.push(again)
      continue
    }
    if (was === main.sha) {
      out.push({ ...pull, missingFrom: was })
      continue
    }
    const unread = { ...again, inMain: last?.inMain ?? false }
    if (left <= 0) {
      out.push(unread)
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
      out.push(unread)
      continue
    }
    // A branch that others go into is no single change.
    const shared = sharedHead(pull.head, repo, {
      defaultBranch: main.name,
      pullRequests: items,
    })
    const closes =
      // Never missing: it has had no commits of its own, as far as is known.
      was !== null &&
      !shared &&
      (await openedByFixer(db, repo.id, pull)) &&
      setupBranches(repo, main.name).includes(pull.base)
    if (!closes || !(await settleOne(db, repo, pull, main, now))) {
      out.push({ ...again, inMain: true })
    }
  }
  return out
}

/** A person can have opened the one from a fix run's branch. */
const openedByFixer = async (db: Db, repoId: string, pull: StoredPull) =>
  pull.isBot &&
  pull.ownBranch &&
  !pull.draft &&
  (await db.fixRun.count({ where: { repoId, prNumber: pull.number } })) > 0

const linesOf = (patch: string, sign: "+" | "-") =>
  new Set(
    patch
      .split("\n")
      .filter((line) => line.startsWith(sign))
      .map((line) => line.slice(1).trim())
      .filter(Boolean),
  )

/**
 * Whether the files of main still have the change: its commits are in main also
 * after a revert. What main did to the same lines since, or what the forge does
 * not show of it, counts as no.
 */
async function changeInMain(
  { forge, repo: name }: Linked,
  pull: StoredPull,
  main: Main,
): Promise<boolean> {
  const own = await forge.readPullFiles(name, pull.number)
  if (!own.ok || own.files.length === 0) return false
  const since = await forge.compare(name, pull.headSha, main.name)
  if (!since.ok) return false
  return own.files.every(({ path, from, patch }) => {
    if (!since.files.some((file) => file === path || file === from)) return true
    const later = since.changes?.find((file) => file.path === path)
    if (from || !patch || !later?.patch || later.from) return false
    return (
      linesOf(patch, "+").isDisjointFrom(linesOf(later.patch, "-")) &&
      linesOf(patch, "-").isDisjointFrom(linesOf(later.patch, "+"))
    )
  })
}

/** False: it stays open, for now or because it may still be wanted. */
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
  if (
    pr.state === "closed" ||
    pr.draft ||
    sha !== pull.headSha ||
    pr.base !== pull.base
  ) {
    return false
  }
  const standing = await linked.forge.readPullStanding(linked.repo, number)
  if (!standing.ok || standing.reopened) return false
  // The branch it goes into has work of its own: main did not take it over.
  const own = await linked.forge.commitsSince(linked.repo, main.name, pull.base)
  if (!own.ok || own.commits.length > 0) return false
  if (!(await changeInMain(linked, pull, main))) return false
  // A fix run on that branch that does not know of the pull request yet.
  const claimed = await fixClaim(db, repo.id, { number, head: pr.head })
  if (claimed && claimed.prNumber !== number) return false
  const active = { activeKey: activeKey(repo.id, number) }
  const merging = await db.pullRun.findUnique({ where: active })
  if (merging?.state === "merging") return false
  const runs = await db.fixRun.findMany({
    where: { ...at, state: { in: UNFINISHED_STATES } },
    include: { issue: { select: { status: true } } },
  })

  const closed = await linked.forge.closePullRequest(linked.repo, number)
  // The next read tries again.
  if (!closed.ok) return false

  const outcome = IN_MAIN.outcome(main.name)
  // Again where a pass wrote to it between the read and the write.
  for (let attempt = 0; attempt < 3; attempt++) {
    const run = await db.pullRun.findUnique({ where: active })
    if (!run) break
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
    if (!done) continue
    if (done.sessionId) {
      await getFixer().stop(done.sessionId)
      await archive(done)
    }
    break
  }
  for (const { issue, ...run } of runs) {
    await countAsMerged(db, run, issue.status === "closed", outcome, now)
  }
  await wakeRepo(db, repo.id, "pull request in main")
  // Without it the pull request is closed all the same.
  await linked.forge.commentOnIssue(linked.repo, number, IN_MAIN.comment)
  return true
}

/** `before`: the run as it was before the close. */
async function countAsMerged(
  db: Db,
  before: FixRun,
  issueClosed: boolean,
  outcome: string,
  now: Date,
): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const run = await db.fixRun.findUnique({ where: { id: before.id } })
    if (!run) return
    // A pass that found it closed a moment ago took that for turned down.
    const turnedDown =
      run.state === "cancelled" && run.outcome === CLOSED_UNMERGED
    if (!UNFINISHED_STATES.includes(run.state) && !turnedDown) return
    const was = { state: before.state, outcome: before.outcome, issueClosed }
    const merged = await move(
      db,
      run,
      { state: "merged", outcome },
      now,
      "Merged",
      `#${before.prNumber}`,
      { was },
    )
    if (!merged) continue
    if (LISTENING.includes(run.state) && run.sessionId) {
      await getFixer().stop(run.sessionId)
    }
    return settle(db, merged)
  }
}

/**
 * Somebody opened one again that was closed here: it is wanted. Its fix run goes
 * back to where it was, and its issue is not fixed any more. A run that was at
 * work goes on by judging what its branch has, as after an answer. A merge that
 * was pressed is over, and can be pressed again.
 */
export async function takeBackOpened(
  db: Db,
  repoId: string,
  { forge, repo: name }: Linked,
  items: StoredPull[],
  now: Date,
): Promise<void> {
  const merged = await db.fixRun.findMany({
    where: {
      repoId,
      prNumber: { in: items.map((pull) => pull.number) },
      state: "merged",
    },
  })
  for (const run of merged) {
    const was = timelineOf(run).at(-1)?.was
    if (!was) continue
    const prNumber = run.prNumber!
    // The list can be older than the close.
    const found = await forge.getPullRequest(name, prNumber)
    if (!found.ok || found.pullRequest.state !== "open") continue

    const waits = was.state === "pr_open" || was.state === "pr_for_human"
    const state = waits ? was.state : "branch_pushed"
    const back = await move(
      db,
      run,
      {
        state,
        outcome: waits ? was.outcome : null,
        error: null,
        ...(waits ? {} : { abandonReason: null }),
        ...(isFinal(state) ? {} : { finishedAt: null }),
      },
      now,
      IN_MAIN.openedAgain,
      `#${prNumber}`,
    )
    if (!back) continue
    const pressed = await db.pullRun.findFirst({
      where: { repoId, prNumber },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    })
    if (
      pressed?.state === "merged" &&
      timelineOf(pressed).at(-1)?.detail === IN_MAIN.detail
    ) {
      const outcome = `${IN_MAIN.openedAgain}.`
      await movePull(db, pressed, { state: "cancelled", outcome }, now, outcome)
    }
    if (!was.issueClosed) await reopen(db, run.issueId, isFinal(state), now)
    await wakeRepo(db, repoId, "pull request opened again")
  }
}

/** `waits`: nothing works on it, as its pull request is with a person. */
async function reopen(
  db: Db,
  issueId: string,
  waits: boolean,
  now: Date,
): Promise<void> {
  await withIssueLock(issueId, async () => {
    if (!waits) {
      // A person opened the issue again first: it is at work now.
      await db.issue.updateMany({
        where: { id: issueId, status: "open" },
        data: { status: "fix_running" },
      })
    }
    const { count } = await db.issue.updateMany({
      // Not one that a person decided otherwise since.
      where: { id: issueId, status: "closed", closeReason: "fixed" },
      data: {
        status: waits ? "open" : "fix_running",
        closeReason: null,
        closedAt: null,
      },
    })
    if (count === 0) return
    await db.activityEntry.create({
      data: {
        issueId,
        type: "status",
        body: IN_MAIN.reopened,
        createdAt: now,
      },
    })
  })
}
