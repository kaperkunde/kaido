import { OF_LIVE_APP } from "@/lib/core/apps/live"
import { batchViews, type BatchView } from "@/lib/core/batches/view"
import { answerHeld } from "@/lib/core/fix/question"
import { packageWaitedFor } from "@/lib/core/fix/release"
import { askedPermission } from "@/lib/core/fix/permission"
import { waits } from "@/lib/core/fix/live"
import { fullRepos } from "@/lib/core/fix/places"
import { HELD_BY, waitsForAny } from "@/lib/core/issues/held"
import { shortRepo } from "@/lib/core/issues/labels"
import { listOpenPulls, type PullRow } from "@/lib/core/pulls/list"
import { stillHeld } from "@/lib/core/review/hold"
import { reviewProgress } from "@/lib/core/review/progress"
import { CI } from "@/lib/core/fix/states"
import { timelineOf } from "@/lib/core/fix/store"
import { fixerRows } from "@/lib/core/fix/fixer"
import { pauseView } from "@/lib/core/fix/usage"
import type { Db } from "@/lib/db"
import { Prisma } from "@/lib/generated/prisma/client"

import {
  isLive,
  issueState,
  runState,
  type BatchFacts,
  type FixerFacts,
  type IssueFacts,
  type RunFacts,
} from "./issue"
import type { State, StateName } from "./types"

/** Reads what `issueState` needs, for one issue or for a whole list. */

const AT_REST: string[] = ["pr_open", "pr_for_human"]

const pullName = (fullName: string, number: number) =>
  `${shortRepo(fullName)} PR ${number}`

export const issueName = (app: string, number: number) => `${app} #${number}`

export async function fixerFacts(db: Db, now: Date): Promise<FixerFacts> {
  const [pause, rows] = await Promise.all([pauseView(db, now), fixerRows(db)])
  const used = rows.filter((row) => row.enabled)
  return {
    pause: pause && { reason: pause.reason, by: pause.by },
    signedOut:
      used.length > 0 &&
      used.every((row) => row.checkedAt !== null && !row.signedIn),
  }
}

const NAMED = { select: { number: true, app: { select: { name: true } } } }

const RUN = {
  id: true,
  number: true,
  repoId: true,
  prNumber: true,
  issueId: true,
  state: true,
  ciState: true,
  attempts: true,
  sessionId: true,
  startedAt: true,
  createdAt: true,
  finishedAt: true,
  updatedAt: true,
  waitingSince: true,
  limitedAt: true,
  waitingForTools: true,
  waitingForId: true,
  waitingForIssueId: true,
  waitingForPull: true,
  waitPackage: true,
  releaseSince: true,
  waitingFor: { select: { issue: NAMED } },
  waitingForIssue: { select: { ...NAMED.select, id: true, status: true } },
  toolCalls: {
    where: { state: { in: ["waiting", "at_pcp"] } },
    select: { id: true },
    take: 1,
  },
  accessRequests: {
    where: { state: "waiting" },
    select: { id: true },
    take: 1,
  },
  repo: { select: { fullName: true, fixingEnabled: true } },
} satisfies Prisma.FixRunSelect

type Run = Prisma.FixRunGetPayload<{ select: typeof RUN }>

const latestOf = (times: (Date | null | undefined)[]) =>
  times.reduce<Date | null>(
    (last, at) => (at && (!last || at > last) ? at : last),
    null,
  )

export const batchFacts = (
  view: BatchView | undefined,
  number: number,
): BatchFacts | null =>
  view
    ? {
        id: view.id,
        queued: view.queued,
        others: view.members.filter((one) => one !== number),
      }
    : null

/** The batches of the runs whose slow checks run in one. */
async function batchesOf(db: Db, runs: Run[]) {
  const repos = runs.flatMap(({ ciState, repoId }) =>
    ciState === CI.batch ? [repoId] : [],
  )
  const views =
    repos.length > 0 ? await batchViews(db, [...new Set(repos)]) : new Map()
  return ({ repoId, prNumber, ciState }: Run) =>
    prNumber !== null && ciState === CI.batch
      ? batchFacts(views.get(`${repoId}#${prNumber}`), prNumber)
      : null
}

/** The repositories with no free place, where one of these runs is in line. */
const fullOf = (db: Db, runs: Run[]) =>
  fullRepos(db, [
    ...new Set(
      runs.flatMap((run) =>
        run.state === "queued" && !waits(run) ? [run.repoId] : [],
      ),
    ),
  ])

export function runFacts(
  run: Run,
  /** Of a run that is not over. */
  live: { timeline: unknown; blockedOn: string | null } | undefined,
  batch: BatchFacts | null,
  /** From `fullOf`. */
  full: ReadonlyMap<string, number>,
): RunFacts {
  const named = (issue: { number: number; app: { name: string } }) =>
    issueName(issue.app.name, issue.number)
  const facts = live && { ...run, ...live }
  const said = facts && timelineOf(facts as never).at(-1)?.at
  return {
    state: run.state,
    ciState: run.ciState,
    started: run.attempts > 0 || run.sessionId !== null,
    limited: run.limitedAt !== null,
    limit: run.state === "queued" ? (full.get(run.repoId) ?? null) : null,
    stopped: Boolean(live?.blockedOn),
    permission: facts ? askedPermission(facts) !== null : false,
    accessAsks: run.accessRequests.length > 0,
    toolAsks: run.toolCalls.length > 0,
    waitsForTools: run.waitingForTools,
    waitsForIssue: run.waitingForIssue
      ? named(run.waitingForIssue)
      : run.waitingFor
        ? named(run.waitingFor.issue)
        : null,
    waitsForRelease:
      run.waitingForIssue?.status === "closed" ||
      packageWaitedFor(run) !== null,
    waitsForPackage: packageWaitedFor(run),
    waitsForPull: run.waitingForPull
      ? pullName(run.repo.fullName, run.waitingForPull)
      : null,
    answerHeld: facts ? answerHeld(facts as never) : false,
    fixingOn: run.repo.fixingEnabled,
    repo: shortRepo(run.repo.fullName),
    createdAt: run.createdAt,
    since: said
      ? new Date(said)
      : (run.finishedAt ?? latestOf([run.createdAt, run.startedAt])),
    batch,
  }
}

const ISSUE = {
  id: true,
  number: true,
  status: true,
  closeReason: true,
  appUndecided: true,
  appRouting: true,
  mainBranch: true,
  fixerSince: true,
  heldAt: true,
  heldByName: true,
  lastReviewedAt: true,
  answeredAt: true,
  createdAt: true,
  openedAt: true,
  closedAt: true,
  duplicateOf: NAMED,
  verdicts: {
    where: { state: { not: "replaced" } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 1,
    select: {
      kind: true,
      state: true,
      ask: true,
      fixerNote: true,
      fixerNoteStep: true,
      ...HELD_BY,
    },
  },
} satisfies Prisma.IssueSelect

const LONG = { id: true, timeline: true, blockedOn: true } as const

/** What the fix runs that are not over say. */
export async function runStates(
  db: Db,
  ids: string[],
  fixer: FixerFacts,
): Promise<Map<string, State>> {
  const where = { id: { in: ids } }
  const [rows, more] = await Promise.all([
    db.fixRun.findMany({ where, select: RUN }),
    db.fixRun.findMany({ where, select: LONG }),
  ])
  const long = new Map(more.map((row) => [row.id, row]))
  const [batchOf, full] = await Promise.all([
    batchesOf(db, rows),
    fullOf(db, rows),
  ])
  return new Map(
    rows.flatMap((run) => {
      const state = runState(
        runFacts(run, long.get(run.id), batchOf(run), full),
        fixer,
      )
      return state ? [[run.id, state] as const] : []
    }),
  )
}

type RunThatCounts = RunFacts & {
  id: string
  repoId: string
  pull: number | null
}

/** The live run of each issue, else its newest. One that only reproduces is none. */
async function runsThatCount(
  db: Db,
  issueIds: string[],
): Promise<Map<string, RunThatCounts>> {
  const rows = await db.fixRun.findMany({
    where: { issueId: { in: issueIds }, reproduceOnly: false },
    orderBy: { number: "asc" },
    select: RUN,
  })
  const counts = new Map<string, Run>()
  for (const run of rows) {
    const before = counts.get(run.issueId)
    if (!before || isLive(run.state) || !isLive(before.state)) {
      counts.set(run.issueId, run)
    }
  }
  const [batchOf, full] = await Promise.all([
    batchesOf(db, [...counts.values()]),
    fullOf(db, [...counts.values()]),
  ])
  const live = [...counts.values()].filter((run) => isLive(run.state))
  const more = new Map(
    (
      await db.fixRun.findMany({
        where: { id: { in: live.map((run) => run.id) } },
        select: LONG,
      })
    ).map((row) => [row.id, row]),
  )
  return new Map(
    [...counts].map(([id, run]) => [
      id,
      {
        ...runFacts(run, more.get(run.id), batchOf(run), full),
        id: run.id,
        repoId: run.repoId,
        pull: run.prNumber,
      },
    ]),
  )
}

/**
 * `pull`: where this is the state of its pull request, so that the issue asks
 * what that one asks. `run`: the fix run that it is about.
 */
export type IssueState = State & {
  pull: { repoId: string; number: number } | null
  run: string | null
}

/** Merged a moment ago: the next tick closes its issue. */
const restOf = (pull: PullRow): State =>
  pull.merged
    ? { ...pull.at, state: "fixing", reason: "merging", next: "fixer" }
    : pull.at

export async function issueStates(
  db: Db,
  orgId: string,
  where: Prisma.IssueWhereInput,
  now = new Date(),
): Promise<Map<string, IssueState>> {
  const rows = await db.issue.findMany({
    where: { AND: [{ orgId }, where] },
    select: ISSUE,
  })
  if (rows.length === 0) return new Map()
  const open = rows.filter((row) => row.status !== "closed")
  const [progress, fixer, runs] = await Promise.all([
    reviewProgress(
      db,
      orgId,
      now,
      open.map((row) => row.id),
    ),
    fixerFacts(db, now),
    runsThatCount(
      db,
      open.map((row) => row.id),
    ),
  ])
  // Where only the pull request is left, the issue is at what that one is at.
  const resting = [...runs.values()].filter(
    (run) => AT_REST.includes(run.state) && run.pull !== null,
  )
  const pulls =
    resting.length > 0 ? (await listOpenPulls(db, orgId, {}, now)).all : []
  const states = new Map<string, IssueState>()
  for (const row of rows) {
    const [verdict] = row.verdicts
    const planned = progress({
      id: row.id,
      status: "new",
      appUndecided: false,
    })!.state
    let waitsFor: IssueFacts["waitsFor"] = null
    if (
      row.status === "open" &&
      verdict?.kind === "hold" &&
      waitsForAny(verdict)
    ) {
      const target = await stillHeld(db, row.id, verdict)
      const app =
        target?.issue &&
        (await db.app.findUnique({
          where: { id: target.issue.appId },
          select: { name: true },
        }))
      const since = { at: verdict.createdAt }
      waitsFor = target?.issue
        ? {
            name: issueName(app?.name ?? "", target.issue.number),
            reason: target.issue.status === "closed" ? "release" : "issue",
            ...since,
          }
        : target && {
            name: pullName(target.pull.repo.fullName, target.pull.number),
            reason: "pull_request",
            ...since,
          }
    }
    const run = runs.get(row.id) ?? null
    const pull =
      run && AT_REST.includes(run.state)
        ? pulls.find(
            (one) => one.repoId === run.repoId && one.number === run.pull,
          )
        : undefined
    const state = issueState(
      {
        ...row,
        duplicateOf:
          row.duplicateOf &&
          issueName(row.duplicateOf.app.name, row.duplicateOf.number),
        reviewing: planned === "running",
        planned,
        question:
          verdict?.state === "awaiting_review"
            ? {
                by:
                  verdict.fixerNote !== null || row.fixerSince
                    ? "fixer"
                    : "triage",
                ready: verdict.ask !== null,
                at: verdict.createdAt,
              }
            : null,
        waitsFor,
        run,
        pull: pull && !pull.closed ? restOf(pull) : null,
      },
      fixer,
    )
    states.set(row.id, {
      ...state,
      pull:
        pull && state === pull.at
          ? { repoId: pull.repoId, number: pull.number }
          : null,
      run: run?.id ?? null,
    })
  }
  return states
}

export async function stateOfIssue(
  db: Db,
  issue: { id: string; orgId: string },
  now = new Date(),
): Promise<State> {
  const states = await issueStates(db, issue.orgId, { id: issue.id }, now)
  return states.get(issue.id)!
}

/** The ids of the open issues that are in one of these states. */
export async function issuesIn(
  db: Db,
  orgId: string,
  wanted: StateName[],
  now = new Date(),
): Promise<Map<string, IssueState>> {
  const states = await issueStates(
    db,
    orgId,
    { ...OF_LIVE_APP, status: { not: "closed" } },
    now,
  )
  return new Map([...states].filter(([, { state }]) => wanted.includes(state)))
}
