import { MAX_WAIT_MS } from "@/lib/core/fix/waits"
import { forgeFor } from "@/lib/core/forge"
import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"
import { WAIT, WAIT_PULL } from "@/lib/strings/fix"

import { oneLine } from "./claude-sessions"
import { lastWaitEvent } from "./issue-wait"
import { LOOK_EVERY_MS } from "./outside"
import { settle } from "./settle"
import { move } from "./store"
import { MAX_WAITS, type FixWait, type PullWait } from "./wait"

/**
 * A run that waits for a pull request of its repository, whoever opened it. It
 * is `queued` with its session, holds no place, and asks nobody: whether a
 * person has to do something about that pull request is said once, by its own
 * card (`lib/core/pulls/ready.ts`). Kaido merges nothing for it. The wait ends
 * when it is merged or closed, and the session checks what that means.
 */

/** False: the run may not wait for it. One that is settled ends at once. */
export async function waitForPull(
  db: Db,
  run: FixRun,
  { pull, note }: PullWait,
  now: Date,
): Promise<boolean> {
  const before = run.waitedForPulls
  if (before.length >= MAX_WAITS || before.includes(pull)) return false
  await move(
    db,
    run,
    {
      state: "queued",
      waitingForId: null,
      waitingForPull: pull,
      waitedForPulls: [...before, pull],
      // No wait for another fix: `afterWait` finds nothing to look at.
      waitUntil: null,
      waitNote: note,
      waitingSince: now,
      blockedOn: null,
      error: null,
    },
    now,
    WAIT_PULL.waits(pull),
    oneLine(note, 300),
  )
  return true
}

/** The pull request that the run's last wait was for, once that is over. */
export const pullWaitedFor = (run: FixRun): number | null =>
  lastWaitEvent(run) === WAIT_PULL.over
    ? (run.waitedForPulls.at(-1) ?? null)
    : null

/** What the session is told, by how the pull request is now. */
export async function pullWords(
  db: Db,
  run: FixRun,
  number: number,
): Promise<{ ok: true; words: string } | { ok: false; message: string }> {
  const linked = await forgeFor(db, run.repoId)
  if (!linked.ok) return linked
  const found = await linked.forge.getPullRequest(linked.repo, number)
  if (!found.ok) {
    return found.code === "NOT_FOUND" ? { ok: true, words: WAIT.alone } : found
  }
  const { merged, state, base, mergeCommit } = found.pullRequest
  if (!merged) {
    return { ok: true, words: WAIT_PULL[state](number) }
  }
  // Another branch's name is somebody's words.
  const into = [run.baseBranch, run.targetBranch].includes(base) ? base : null
  return {
    ok: true,
    words: WAIT_PULL.merged(number, into, run.baseBranch, mergeCommit),
  }
}

/** The commit that a merged run became, where the forge says it now. */
export async function mergeCommitOf(
  db: Db,
  run: FixRun,
): Promise<string | undefined> {
  if (!run.prNumber) return undefined
  const linked = await forgeFor(db, run.repoId)
  if (!linked.ok) return undefined
  const found = await linked.forge.getPullRequest(linked.repo, run.prNumber)
  return found.ok ? found.pullRequest.mergeCommit : undefined
}

/**
 * The fix that a run waits for has its pull request with a person, so its run
 * is over but nothing is merged: the wait goes on for the pull request. False:
 * this is no such wait, or the run waited for that one before.
 */
export async function waitForHanded(
  db: Db,
  run: FixRun,
  target: FixRun,
  { until, note }: Pick<FixWait, "until" | "note">,
  now: Date,
): Promise<boolean> {
  if (until !== "merged" || target.state !== "pr_for_human") return false
  const pull = target.prNumber
  if (pull === null) return false
  return waitForPull(db, run, { pull, until: "settled", note }, now)
}

/** Ends the waits in a repository that are over: those runs are next. */
export async function endPullWaits(
  db: Db,
  repoId: string,
  now: Date,
): Promise<void> {
  const runs = await db.fixRun.findMany({
    where: { repoId, state: "queued", waitingForPull: { not: null } },
    orderBy: [{ createdAt: "asc" }, { number: "asc" }],
    include: { issue: { select: { status: true } } },
  })
  for (const { issue, ...run } of runs) {
    if (issue.status === "closed") {
      const ended = await move(
        db,
        run,
        { state: "cancelled", outcome: WAIT.issueClosed },
        now,
        "Cancelled",
        WAIT.issueClosed,
      )
      if (ended) await settle(db, ended)
      continue
    }
    const since = run.waitingSince ?? now
    const looked = run.updatedAt > since
    if (looked && now.getTime() - +run.updatedAt < LOOK_EVERY_MS) continue
    const number = run.waitingForPull!
    const over = (detail: string) =>
      move(db, run, { waitingForPull: null }, now, WAIT_PULL.over, detail)
    const linked = await forgeFor(db, repoId)
    const found = linked.ok
      ? await linked.forge.getPullRequest(linked.repo, number)
      : linked
    if (found.ok && found.pullRequest.merged) {
      await over(WAIT_PULL.wasMerged(number))
    } else if (found.ok && found.pullRequest.state === "closed") {
      await over(WAIT_PULL.wasClosed(number))
    } else if (!found.ok && found.code === "NOT_FOUND") {
      await over(WAIT_PULL.notThere(number))
    } else if (now.getTime() - since.getTime() >= MAX_WAIT_MS) {
      await over(WAIT_PULL.tooLong(number))
    } else {
      await move(db, run, {}, now)
    }
  }
}
