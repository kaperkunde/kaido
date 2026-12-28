import { pauseView, type PauseView } from "@/lib/core/fix/usage"
import { nextDue } from "@/lib/core/review/schedule"
import type { Db } from "@/lib/db"
import type {
  Issue,
  Organization,
  PullRun,
  Repo,
} from "@/lib/generated/prisma/client"
import { env } from "@/lib/env"
import { JUDGE, MERGE, PULL_RUN, PULLS, TRIAGE } from "@/lib/strings/pulls"

import { needsWork, ruleCapView, sharedHead, tries } from "./care"
import { isJudged, leftFor, staysWith } from "./judge"
import { listOpenPulls } from "./list"
import { storedPulls, type StoredPull } from "./snapshot"
import { isOver } from "./store"

/**
 * The open pull requests sorted by whose move it is, so that a person can
 * decide the plain ones together (./decide) and look at the others one by one.
 * It reads what the list reads and asks the forge nothing.
 */

/** In the order they are shown. */
export const KINDS = ["decision", "routine", "at_work", "waiting"] as const
export type Kind = (typeof KINDS)[number]

export const DECISIONS = ["merge", "fix", "close"] as const
export type Decision = (typeof DECISIONS)[number]

type Row = Awaited<ReturnType<typeof listOpenPulls>>["items"][number]
type Run = Pick<
  PullRun,
  "id" | "state" | "merge" | "mergeBy" | "headSha" | "ask"
>

type Sorted = {
  kind: Kind
  /** What can be decided together with others. */
  action: Decision | null
  /** Untrusted: it can be in the fixer's or the model's words. */
  reason: string
}

const decision = (reason: string, action: Decision | null = null): Sorted => ({
  kind: "decision",
  action,
  reason,
})

/** What Kaido recommends, with nothing about it that needs a closer look. */
const routine = (action: Decision, reason: string): Sorted => ({
  kind: "routine",
  action,
  reason,
})

function sort(
  row: Row,
  pull: StoredPull,
  run: Run | undefined,
  around: {
    /** The open one whose branch it goes into. */
    dependsOn: number | null
    /** Others merge into its branch. */
    shared: boolean
  },
): Sorted {
  const waits = row.waitsFor ?? ""
  const active = run !== undefined && !isOver(run.state)
  if (!row.needsYou) {
    const atWork = row.batch !== null || row.fixRun?.working || active
    return { kind: atWork ? "at_work" : "waiting", action: null, reason: waits }
  }
  if (!row.github) return decision(MERGE.github)
  if (row.block) return decision(row.block.title)
  if (row.fixer?.permission) return decision(TRIAGE.permission)
  if (row.protectedChange) return decision(row.protectedChange)
  const files = pull.ciFiles ?? []
  if (files.length > 0) return decision(JUDGE.protected(files.join(", ")))
  if (row.fixRun?.working) return decision(waits)
  // It was asked for, and failed for the same reason again and again.
  if (row.fixer?.stuck) return decision(row.fixer.outcome ?? waits, "fix")
  if (active) return decision(waits)
  // The session that stopped here has a question of its own.
  if (run?.ask && run.headSha === pull.headSha && row.ask) {
    return decision(row.ask.question)
  }
  // Who opened it, and what a review or the team's rule says.
  const stays =
    staysWith(pull) ??
    (row.judged?.verdict === "person" && !row.fixRun ? row.judged.reason : null)
  if (stays) return decision(stays)
  if (around.dependsOn !== null) {
    return decision(TRIAGE.stacked(around.dependsOn))
  }

  const advice = row.opinion?.state === "made" ? row.opinion : null
  const why = advice?.summary ?? row.ask?.summary ?? row.title
  if (advice?.verdict === "close") {
    return around.shared ? decision(why) : routine("close", why)
  }
  if (row.hold) return decision(row.hold)
  if (row.needsPerson) return decision(waits)
  if (advice?.verdict === "fix") {
    if (around.shared) return decision(MERGE.shared)
    if (!row.fixing) return decision(MERGE.fixingOff(row.repo))
    return routine("fix", row.toFix ?? why)
  }
  if (!row.ready) return decision(waits)
  return advice?.verdict === "merge"
    ? routine("merge", why)
    : decision(TRIAGE.noOpinion)
}

/** What about the issue it was made for needs a person's look, or null. */
function issueWhy(
  issues: Pick<Issue, "number" | "confidential" | "status" | "closeReason">[],
): string | null {
  const why = issues.flatMap((issue) => [
    ...(issue.confidential ? [TRIAGE.issue.confidential(issue.number)] : []),
    ...(issue.status === "closed" && issue.closeReason !== "fixed"
      ? [TRIAGE.issue.closed(issue.number, issue.closeReason)]
      : []),
  ])
  return why.length > 0 ? why.join(" ") : null
}

/** One whose issue needs a look is a decision, whatever else speaks for it. */
function withIssue(
  sorted: Sorted,
  why: string | null,
): Sorted & { acceptIssue: string | null } {
  if (!why || sorted.kind === "at_work" || sorted.kind === "waiting") {
    return { ...sorted, acceptIssue: null }
  }
  return {
    ...decision(`${why} ${sorted.reason}`.trim(), sorted.action),
    acceptIssue: sorted.action && why,
  }
}

/** The issues that Kaido's fix runs made these for, by `keyOf`. */
async function issuesOf(db: Db, orgId: string, rows: Row[]) {
  const byRun = new Map(
    rows.flatMap((row) => (row.fixRun ? [[row.fixRun.id, row] as const] : [])),
  )
  const runs = await db.fixRun.findMany({
    where: {
      orgId,
      OR: [
        { id: { in: [...byRun.keys()] } },
        {
          repoId: { in: [...new Set(rows.map((row) => row.repoId))] },
          prNumber: { in: [...new Set(rows.map((row) => row.number))] },
        },
      ],
    },
    select: {
      id: true,
      repoId: true,
      prNumber: true,
      issue: {
        select: {
          number: true,
          confidential: true,
          status: true,
          closeReason: true,
        },
      },
    },
    orderBy: { issue: { number: "asc" } },
  })
  const found = new Map<string, Map<number, (typeof runs)[number]["issue"]>>()
  for (const { id, repoId, prNumber, issue } of runs) {
    const row = byRun.get(id)
    const keys = [
      ...(row ? [keyOf(row)] : []),
      ...(prNumber === null ? [] : [keyOf({ repoId, number: prNumber })]),
    ]
    for (const key of keys) {
      found.set(key, (found.get(key) ?? new Map()).set(issue.number, issue))
    }
  }
  return (row: Row) => [...(found.get(keyOf(row))?.values() ?? [])]
}

/** Why the rule did not take up one that waits for a person: as in ./care. */
async function notAutomatic(
  db: Db,
  {
    org,
    repo,
    row,
    pull,
    shared,
    capped,
    planned,
  }: {
    org: Organization
    repo: Repo
    row: Row
    pull: StoredPull
    shared: boolean
    capped: boolean
    planned: boolean
  },
): Promise<string | null> {
  if (!row.github) return null
  if (!org.pullCare) return PULLS.careOff
  if (!repo.fixingEnabled) return TRIAGE.auto.fixingOff(repo.fullName)
  if (!pull.ownBranch) return JUDGE.fork
  if (row.dropped) return TRIAGE.auto.dropped
  if (shared) return PULL_RUN.shared
  const red = needsWork(pull)
  const left =
    leftFor(pull) ?? (row.fixRun ? JUDGE.ownFix(row.fixRun.number) : null)
  if (!red && !org.pullJudge) return TRIAGE.auto.mayNot
  if (!red && left) return left
  if (org.pullJudge && !left && (await isJudged(db, repo.id, pull, red))) {
    return TRIAGE.auto.judged
  }
  const { allowed } = await tries(db, repo.id, pull, false, !red)
  if (!allowed) return TRIAGE.auto.tried
  if (capped) return TRIAGE.auto.capped
  return planned ? TRIAGE.auto.next : TRIAGE.auto.byHand
}

export type Triaged = Sorted & {
  repoId: string
  number: number
  title: string
  url: string | null
  head: string
  base: string
  checks: Row["checks"]
  conflicts: boolean | null
  recommends: NonNullable<Row["opinion"]>["verdict"]
  /** What a person has to accept, by itself, before `action` is taken. */
  acceptIssue: string | null
  dependsOn: number | null
  /** A merge that was asked for, or that a verdict decided. */
  merge: { runId: string; by: string | null; head: string } | null
  mergesItself: boolean
  /** The fixer is to put this right first, although its checks pass. */
  toFix: boolean
  stuck: boolean
}

const keyOf = (pull: { repoId: string; number: number }): string =>
  `${pull.repoId}#${pull.number}`

/** Every open one, sorted, by "<repo id>#<number>". */
export async function sortedPulls(
  db: Db,
  orgId: string,
  repoId: string | undefined,
  now: Date,
) {
  const [{ items, ...list }, repos] = await Promise.all([
    listOpenPulls(
      db,
      orgId,
      { repoId, hideMerged: true, limit: Infinity },
      now,
    ),
    db.repo.findMany({
      where: { orgId, ...(repoId ? { id: repoId } : {}) },
      include: { pullRequestSnapshot: true },
      orderBy: { fullName: "asc" },
    }),
  ])
  const runs = new Map(
    (
      await db.pullRun.findMany({
        where: { orgId, repoId: { in: repos.map((repo) => repo.id) } },
        orderBy: [
          { repoId: "asc" },
          { prNumber: "asc" },
          { createdAt: "desc" },
          { id: "desc" },
        ],
        distinct: ["repoId", "prNumber"],
        select: {
          id: true,
          repoId: true,
          prNumber: true,
          state: true,
          merge: true,
          mergeBy: true,
          headSha: true,
          ask: true,
        },
      })
    ).map(
      (run) =>
        [keyOf({ repoId: run.repoId, number: run.prNumber }), run] as const,
    ),
  )
  const issues = await issuesOf(db, orgId, items)
  const stored = new Map(
    repos.map((repo) => [
      repo.id,
      storedPulls(repo.pullRequestSnapshot?.items),
    ]),
  )
  const all = new Map(
    items.flatMap((row) => {
      const repo = repos.find((one) => one.id === row.repoId)
      const open = (stored.get(row.repoId) ?? []).filter((one) => !one.closed)
      const pull = open.find((one) => one.number === row.number)
      if (!repo || !pull) return []
      const run = runs.get(keyOf(row))
      const below = open.find(
        (one) =>
          one.ownBranch && one.head === pull.base && one.number !== pull.number,
      )
      const dependsOn = below?.number ?? null
      const shared =
        pull.ownBranch &&
        sharedHead(pull.head, repo, { defaultBranch: null, pullRequests: open })
      const waiting = run?.merge && !isOver(run.state)
      const triaged: Triaged = {
        ...withIssue(
          sort(row, pull, run, { dependsOn, shared }),
          issueWhy(issues(row)),
        ),
        repoId: row.repoId,
        number: row.number,
        title: row.title,
        url: row.url,
        head: row.head,
        base: row.base,
        checks: row.checks,
        conflicts: row.conflicts,
        recommends: row.opinion?.verdict ?? null,
        dependsOn,
        merge: waiting
          ? { runId: run.id, by: run.mergeBy, head: run.headSha }
          : null,
        mergesItself: row.fixRun?.merges ?? false,
        toFix:
          row.toFix !== null &&
          row.checks !== "failed" &&
          row.conflicts !== true,
        stuck: row.fixer?.stuck ?? false,
      }
      return [[keyOf(row), { triaged, row, pull, repo, shared }] as const]
    }),
  )
  return { all, list }
}

export type Automation = {
  enabled: boolean
  mayMergeAndClose: boolean
  started: number
  limit: number
  freeAt: string | null
  nextAt: string | null
  pause: PauseView | null
}

export async function triagePulls(
  db: Db,
  orgId: string,
  input: { repoId?: string; kind?: Kind; offset: number; limit: number },
  now: Date,
) {
  const org = await db.organization.findUniqueOrThrow({ where: { id: orgId } })
  const [{ all, list }, cap, pause] = await Promise.all([
    sortedPulls(db, orgId, input.repoId, now),
    ruleCapView(db, orgId, now, org.pullRunsPerDay),
    pauseView(db, now),
  ])
  const nextAt =
    env().KAIDO_SCHEDULER === "off"
      ? null
      : (org.reviewNextAt ?? nextDue(org, now))
  const rows = [...all.values()]
  const matching = rows
    .filter(({ triaged }) => !input.kind || triaged.kind === input.kind)
    .sort(
      (a, b) =>
        KINDS.indexOf(a.triaged.kind) - KINDS.indexOf(b.triaged.kind) ||
        a.repo.fullName.localeCompare(b.repo.fullName) ||
        a.row.base.localeCompare(b.row.base) ||
        a.row.number - b.row.number,
    )
  const shown = await Promise.all(
    matching
      .slice(input.offset, input.offset + input.limit)
      .map(async ({ triaged, ...rest }) => ({
        ...rest,
        triaged,
        notAutomatic:
          rest.row.needsYou && !triaged.merge && !rest.row.fixRun?.working
            ? await notAutomatic(db, {
                ...rest,
                org,
                capped: cap.capReached,
                planned: nextAt !== null,
              })
            : null,
      })),
  )
  const groups = Map.groupBy(shown, ({ row }) => `${row.repoId} ${row.base}`)
  const automation: Automation = {
    enabled: org.pullCare,
    mayMergeAndClose: org.pullJudge,
    started: cap.scheduledRunsUsed,
    limit: cap.scheduledRunsPerDay,
    freeAt: cap.nextScheduledSlotAt,
    nextAt: nextAt?.toISOString() ?? null,
    pause,
  }
  return {
    groups: [...groups.values()].map((group) => ({
      repoId: group[0]!.row.repoId,
      repo: group[0]!.row.repo,
      base: group[0]!.row.base,
      batching: group[0]!.repo.batching,
      pullRequests: group.map(({ triaged, notAutomatic }) => ({
        ...triaged,
        notAutomatic,
      })),
    })),
    total: matching.length,
    counts: Object.fromEntries(
      KINDS.map((kind) => [
        kind,
        rows.filter(({ triaged }) => triaged.kind === kind).length,
      ]),
    ) as Record<Kind, number>,
    automation,
    unreadable: list.unreadable,
    notReadYet: list.notReadYet,
    truncated: list.truncated,
  }
}
