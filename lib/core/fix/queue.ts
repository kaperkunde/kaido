import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { QueuedFix, QueueFixInput } from "@/lib/core/contracts/seams"
import { nextFixRunNumber } from "@/lib/core/counters"
import { kaidoJobs } from "@/lib/core/jobs"
import { usedBy } from "@/lib/core/repos/links"
import { runsToday, trustedReports } from "@/lib/core/trust/evaluate"
import type { Db } from "@/lib/db"
import { trustActivity } from "@/lib/strings/trust"

import { landing } from "./delivery"
import { ACTIVE_STATES } from "./states"

class NoLongerTrusted extends Error {}

/** Asks for the repository's queue to be looked at. */
export async function wakeRepo(db: Db, repoId: string, reason: string) {
  await kaidoJobs(db).enqueue({ scope: repoId, source: "fix", reason })
}

/**
 * Adds a run to a repository's queue. An issue that already has a run under
 * way on that repository gets that run back.
 */
export async function queueFixRun(
  db: Db,
  input: QueueFixInput,
): Promise<Result<QueuedFix>> {
  const issue = await db.issue.findUnique({ where: { id: input.issueId } })
  const repo = await db.repo.findFirst({
    where: { id: input.repoId, ...usedBy(issue?.appId ?? "") },
    include: { connection: { select: { provider: true } } },
  })
  // An issue whose app is not chosen has no repository to be fixed in yet.
  if (!issue || issue.appUndecided || !repo) {
    return fail("NOT_FOUND", "That issue or repository does not exist.")
  }
  if (repo.connection.provider !== "github") {
    return fail("INVALID", "Fixing needs a GitHub repository.")
  }
  if (!repo.fixingEnabled) {
    return fail("INVALID", `Fixing is off for ${repo.fullName}.`)
  }
  const existing = await db.fixRun.findFirst({
    where: { issueId: issue.id, repoId: repo.id, state: { in: ACTIVE_STATES } },
  })
  if (existing) return ok({ fixRun: existing })

  // What the verdict picked, held against the settings as they are now.
  const verdict = input.verdictId
    ? await db.verdict.findFirst({
        where: {
          id: input.verdictId,
          issueId: issue.id,
          repoId: repo.id,
          kind: "fix",
        },
      })
    : null
  const picked = verdict?.delivery === "branch_only" ? null : verdict?.delivery
  const strategy = landing(repo, picked)
  const deliveryByRules = Boolean(
    verdict?.deliveryByRules && picked === strategy,
  )
  const event = deliveryByRules
    ? "Queued, delivery chosen by the rules"
    : "Queued"

  // A verdict made on trust: who it rests on now, not then.
  const trusted = Boolean(verdict?.trustedName)
  const found = trusted ? await trustedReports(db, issue) : []
  const wanted = found.some((row) => row.replied) ? [] : found

  const now = new Date()
  const create = db.$transaction(async (tx) => {
    // Takes the organization's row, so the daily limit counts one at a time.
    const number = await nextFixRunNumber(tx, issue.orgId)
    let requester = null
    for (const row of wanted) {
      if ((await runsToday(tx, issue.orgId, row.person, now)) < row.dailyCap) {
        requester = row
        break
      }
    }
    if (input.mustBeTrusted && trusted && !requester) {
      throw new NoLongerTrusted()
    }
    // A trusted verdict queued again (a retry) after the trust went: it does
    // not merge. An approval is a new verdict, which carries the suggested "pr".
    const lapsed = trusted && !requester && strategy === "merge_dev"
    const detail = requester
      ? trustActivity.runDetail(requester.name, verdict!.reviewerSaid ?? "fix")
      : undefined
    return tx.fixRun.create({
      data: {
        orgId: issue.orgId,
        number,
        issueId: issue.id,
        repoId: repo.id,
        verdictId: input.verdictId ?? null,
        strategy: lapsed ? "pr" : strategy,
        deliveryByRules: deliveryByRules && !lapsed,
        baseBranch: repo.baseBranch,
        targetBranch: repo.targetBranch,
        trustedPerson: requester?.person ?? null,
        trustedRequesterId: requester?.entryId ?? null,
        trustedName: requester?.name ?? null,
        createdAt: now,
        timeline: [
          { at: now.toISOString(), event, ...(detail ? { detail } : {}) },
        ],
      },
    })
  })
  let fixRun
  try {
    fixRun = await create
  } catch (error) {
    if (!(error instanceof NoLongerTrusted)) throw error
    return fail("CONFLICT", "The issue changed in the meantime. Look again.")
  }
  await wakeRepo(db, repo.id, `fix run ${fixRun.number} queued`)
  return ok({ fixRun })
}
