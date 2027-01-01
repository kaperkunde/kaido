import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Decision } from "@/lib/core/contracts/verdict"
import { leadsTo, pullLeadsTo, standingOf } from "@/lib/core/fix/findings"
import { LOOK_EVERY_MS } from "@/lib/core/fix/outside"
import { forgeFor } from "@/lib/core/forge"
import { heldFor, type HeldBy } from "@/lib/core/issues/held"
import type { Db } from "@/lib/db"
import type { Issue, Repo } from "@/lib/generated/prisma/client"
import { HOLD } from "@/lib/strings/review"

import { pullRepos, repoCalled } from "./pulls-named"

/**
 * A hold that waits for another issue or for a pull request. The reviewer
 * leaves the issue alone until the issue is solved and live, or closed
 * otherwise, or until the pull request is merged or closed, and then looks at
 * it at once (`select.ts`, `tick.ts`). Where that issue is merged and open only
 * for a step that a person does, the wait is over too, unless it began later.
 * What may be waited for and when a wait is over are the same question, so no
 * wait can end the moment it begins.
 */

export type WaitTarget =
  | { issue: Issue; pull: null }
  | { issue: null; pull: { repo: Repo; number: number } }

/** The issue that is still to be solved, or null when nothing is left to wait for. */
async function stillWaits(
  db: Db,
  issueId: string,
  waitsForId: string,
  /** When it was decided that it waits. */
  asked: Date,
): Promise<Issue | null> {
  const found = await standingOf(db, waitsForId)
  // Only a step by hand is left there. Who chose to wait knowing that needs it.
  const forStep = found?.standing === "merged" && asked > found.since!
  if (!found || (found.standing !== "waiting" && !forStep)) return null
  const { issue } = found
  // Nobody works on an archived app's issues.
  const archived = await db.app.count({
    where: { id: issue.appId, archivedAt: { not: null } },
  })
  // Itself, or one that waits for it: that would never end.
  if (archived > 0 || (await leadsTo(db, issue.id, issueId))) return null
  return issue
}

/**
 * What a hold still waits for, or null when nothing is left. It asks no forge:
 * `lookAtHeldPulls` writes down how a pull request ended.
 */
export async function stillHeld(
  db: Db,
  issueId: string,
  by: HeldBy,
): Promise<WaitTarget | null> {
  if (by.waitsForId) {
    const issue = await stillWaits(db, issueId, by.waitsForId, by.createdAt)
    return issue && { issue, pull: null }
  }
  if (!by.waitsForPull || !by.waitsForRepoId || by.pullEnded) return null
  const pull = { repoId: by.waitsForRepoId, number: by.waitsForPull }
  const repo = await db.repo.findUnique({ where: { id: pull.repoId } })
  if (!repo || (await pullLeadsTo(db, pull, issueId))) return null
  return { issue: null, pull: { repo, number: pull.number } }
}

type Holdable = Pick<Issue, "id" | "orgId" | "mainBranch">

async function issueTarget(
  db: Db,
  issue: Holdable,
  number: number,
  now: Date,
): Promise<Result<{ target: WaitTarget }>> {
  const no = (message: string) =>
    fail("INVALID", message, { field: "waitsFor" })
  const named = await db.issue.findUnique({
    where: { orgId_number: { orgId: issue.orgId, number } },
    select: { id: true },
  })
  if (!named) return no(HOLD.unknown(number))
  const target = await stillWaits(db, issue.id, named.id, now)
  return target
    ? ok({ target: { issue: target, pull: null } })
    : no(HOLD.nothingToWaitFor(number))
}

async function pullTarget(
  db: Db,
  issue: Holdable,
  { repo: name, number }: { repo: string; number: number },
): Promise<Result<{ target: WaitTarget }>> {
  const no = (message: string) =>
    fail("INVALID", message, { field: "waitsForPull" })
  const repo = repoCalled(await pullRepos(db, issue.orgId), name)
  if (!repo) return no(HOLD.unknownRepo(name))
  const linked = await forgeFor(db, repo.id)
  if (!linked.ok) return linked
  const found = await linked.forge.getPullRequest(linked.repo, number)
  if (!found.ok) {
    return found.code === "NOT_FOUND"
      ? no(HOLD.unknownPull(repo.fullName, number))
      : found
  }
  const { state, merged } = found.pullRequest
  const over = merged || state !== "open"
  if (over || (await pullLeadsTo(db, { repoId: repo.id, number }, issue.id))) {
    return no(HOLD.pullIsOver(repo.fullName, number))
  }
  return ok({ target: { issue: null, pull: { repo, number } } })
}

/** What a hold names, if it may wait for it. Null: it names nothing. */
export async function holdTarget(
  db: Db,
  issue: Holdable,
  { waitsFor, waitsForPull }: Omit<Extract<Decision, { kind: "hold" }>, "kind">,
  now = new Date(),
): Promise<Result<{ target: WaitTarget | null }>> {
  if (!waitsFor && !waitsForPull) return ok({ target: null })
  const no = (message: string) =>
    fail("INVALID", message, { field: waitsFor ? "waitsFor" : "waitsForPull" })
  // Kaido closes it by itself, and the reviewer does not look at it.
  if (issue.mainBranch) return no(HOLD.mainBranch)
  if (waitsFor && waitsForPull) return no(HOLD.oneOnly)
  return waitsFor
    ? issueTarget(db, issue, waitsFor, now)
    : pullTarget(db, issue, waitsForPull!)
}

/**
 * Asks the forge how the pull requests stand that issues are held for. One that
 * it does not tell of now is looked at again later.
 */
export async function lookAtHeldPulls(db: Db, now: Date): Promise<void> {
  const held = await heldFor(db, {
    verdicts: { some: { waitsForPull: { not: null }, pullEnded: null } },
  })
  for (const { by } of held) {
    const { waitsForPull: number, waitsForRepoId: repoId } = by
    if (!number || !repoId || by.pullEnded) continue
    if (by.pullLookedAt && +now - +by.pullLookedAt < LOOK_EVERY_MS) continue
    try {
      const linked = await forgeFor(db, repoId)
      const found = linked.ok
        ? await linked.forge.getPullRequest(linked.repo, number)
        : null
      const pullEnded = found?.ok
        ? found.pullRequest.merged
          ? "merged"
          : found.pullRequest.state === "closed"
            ? "closed"
            : null
        : found?.code === "NOT_FOUND"
          ? "gone"
          : null
      await db.verdict.update({
        where: { id: by.id },
        data: { pullLookedAt: now, pullEnded },
      })
    } catch (error) {
      console.error(
        "[review] a pull request that an issue waits for was not read",
        error instanceof Error ? error.name : "error",
      )
    }
  }
}
