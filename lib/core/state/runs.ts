import { listOpenPulls } from "@/lib/core/pulls/list"
import { isOver } from "@/lib/core/pulls/store"
import type { Db } from "@/lib/db"
import type { FixState, PullRunState } from "@/lib/generated/prisma/enums"

import { stateView } from "./issue"
import { fixerFacts, issueStates, runStates } from "./read"
import type { Reason, State, StateView } from "./types"

/**
 * What the fixer's runs are at, in the six states. A run that its issue or
 * pull request still waits for says what that one says, so that a list of runs
 * and the card agree. One that is over says how it ended.
 */

export type RunView = {
  state: StateView
  /** The card of its issue or pull request says so too. */
  onCard: boolean
}

const ENDED: Partial<Record<FixState, Reason>> = {
  merged: "merged",
  failed: "failed",
  cancelled: "stopped",
  branch_only: "no_pull_request",
  abandoned: "no_change",
  reproduced: "reproduced",
  not_reproduced: "not_reproduced",
  passed: "recovered",
}

const PULL_ENDED: Partial<Record<PullRunState, Reason>> = {
  merged: "merged",
  failed: "failed",
  stopped: "stopped",
  cancelled: "stopped",
  passed: "checks_passed",
}

const done = (reason: Reason, since: Date | null): State => ({
  state: "done",
  reason,
  owner: "fixer",
  next: "nobody",
  what: null,
  since,
})

/** A person is asked about how it ended, so it is not done for them. */
const stillAsked = ({ state, owner }: State) =>
  state === "needs_you" && owner === "fixer"

export async function fixRunViews(
  db: Db,
  orgId: string,
  ids: string[],
  now = new Date(),
): Promise<Map<string, RunView>> {
  const rows = await db.fixRun.findMany({
    where: { orgId, id: { in: ids } },
    select: {
      id: true,
      state: true,
      issueId: true,
      finishedAt: true,
      updatedAt: true,
      issue: { select: { status: true } },
    },
  })
  if (rows.length === 0) return new Map()
  const [issues, own] = await Promise.all([
    issueStates(
      db,
      orgId,
      { id: { in: [...new Set(rows.map(({ issueId }) => issueId))] } },
      now,
    ),
    fixerFacts(db, now).then((fixer) =>
      runStates(
        db,
        rows.map(({ id }) => id),
        fixer,
      ),
    ),
  ])
  return new Map(
    rows.map((run) => {
      const issue = issues.get(run.issueId)
      const live = own.get(run.id)
      const counts =
        issue?.run === run.id &&
        issue.state !== "done" &&
        (live !== undefined || stillAsked(issue))
      const state = counts
        ? issue
        : run.issue.status === "closed" || !live
          ? done(ENDED[run.state] ?? "closed", run.finishedAt ?? run.updatedAt)
          : live
      return [run.id, { state: stateView(state), onCard: counts }]
    }),
  )
}

export async function pullRunViews(
  db: Db,
  orgId: string,
  ids: string[],
  now = new Date(),
): Promise<Map<string, RunView>> {
  const rows = await db.pullRun.findMany({
    where: { orgId, id: { in: ids } },
    select: {
      id: true,
      state: true,
      repoId: true,
      prNumber: true,
      updatedAt: true,
    },
  })
  if (rows.length === 0) return new Map()
  const { all } = await listOpenPulls(db, orgId, {}, now)
  return new Map(
    rows.map((run) => {
      const pull = all.find(
        ({ repoId, number }) =>
          repoId === run.repoId && number === run.prNumber,
      )
      const over = isOver(run.state)
      const counts =
        pull !== undefined &&
        pull.fixer?.runId === run.id &&
        (!over || stillAsked(pull.at))
      const state: State = counts
        ? pull.at
        : over
          ? done(PULL_ENDED[run.state] ?? "closed", run.updatedAt)
          : {
              ...done("working", run.updatedAt),
              state: "fixing",
              next: "fixer",
            }
      return [run.id, { state: stateView(state), onCard: counts }]
    }),
  )
}
