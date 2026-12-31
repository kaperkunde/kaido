import { LIVE } from "@/lib/core/apps/live"
import { landing } from "@/lib/core/fix/delivery"
import { pauseView } from "@/lib/core/fix/usage"
import { listOpenPulls } from "@/lib/core/pulls/list"
import { LINKED_FIRST } from "@/lib/core/repos/links"
import type { Db } from "@/lib/db"
import type { FixState, Prisma } from "@/lib/generated/prisma/client"

import { endedBefore, storedRun } from "./checks"

/** What ran on the organization's main branches, from what is stored alone. */

/** Where a fix stands. Only `ready` can be sent to the fixer from here. */
export const MAIN_FIX = [
  "ready",
  "queued",
  "paused",
  "running",
  "asked",
  "waits",
  "pull_request",
  "off",
  "choose_app",
  "closed",
  "next_run",
  "soon",
  "no_app",
] as const
export type MainFix = (typeof MAIN_FIX)[number]

/** Its last run failed, and nobody has to do anything about that now. */
const SETTLED: (MainFix | null)[] = ["closed", "next_run"]

const ORDER = { failing: 0, running: 1, passing: 2 }

const withIssue = {
  include: {
    issue: {
      select: {
        number: true,
        status: true,
        closeReason: true,
        closedAt: true,
        updatedAt: true,
        appUndecided: true,
        fixRuns: {
          where: { reproduceOnly: false },
          orderBy: [{ createdAt: "desc" }, { number: "desc" }],
          take: 1,
          select: { state: true, repoId: true, prNumber: true },
        },
        verdicts: {
          where: { state: "awaiting_review", fixerNote: { not: null } },
          take: 1,
          select: { id: true },
        },
      },
    },
  },
} satisfies Prisma.Repo$mainBranchChecksArgs

type Check = Prisma.MainBranchCheckGetPayload<typeof withIssue>

const WAITING_PULL: FixState[] = ["pr_open", "pr_for_human"]

function fixOf(
  { issue, latest }: Check,
  repo: { fixingEnabled: boolean; apps: unknown[] },
  paused: boolean,
): MainFix {
  if (issue?.status === "closed") {
    // A person let it be, whatever its next runs say.
    if (issue.closeReason !== "fixed") return "closed"
    const run = storedRun(latest)
    if (run && endedBefore(run, issue)) return "next_run"
  }
  if (repo.apps.length === 0) return "no_app"
  // It failed again after the fix: its issue opens again, or there is a new one.
  if (!issue || issue.status === "closed") return "soon"
  if (issue.appUndecided) return "choose_app"
  const run = issue.fixRuns[0]
  const pull = Boolean(run && WAITING_PULL.includes(run.state))
  if (issue.status === "fix_running") {
    if (pull) return "pull_request"
    if (run?.state === "waiting_outside") return "waits"
    // Its next step needs a session, and none starts while the fixer is paused.
    if (paused && (run?.state === "queued" || run?.state === "starting")) {
      return "paused"
    }
    return run?.state === "queued" ? "queued" : "running"
  }
  if (issue.status === "open" && pull) return "pull_request"
  if (!repo.fixingEnabled) return "off"
  return issue.verdicts.length > 0 ? "asked" : "ready"
}

export async function listMainBranches(
  db: Db,
  orgId: string,
  { failing: onlyFailing = false }: { failing?: boolean } = {},
  now = new Date(),
) {
  const repos = await db.repo.findMany({
    // Forgejo repositories are not read.
    where: { orgId, connection: { provider: "github" } },
    orderBy: { fullName: "asc" },
    include: {
      apps: {
        where: { app: LIVE },
        orderBy: LINKED_FIRST,
        select: { app: { select: { slug: true } } },
      },
      mainBranchRead: true,
      mainBranchChecks: withIssue,
    },
  })
  const paused = (await pauseView(db, now)) !== null
  const fixes = new Map(
    repos.flatMap((repo) =>
      repo.mainBranchChecks
        .filter((row) => row.state === "failing")
        .map((row) => [row.id, fixOf(row, repo, paused)] as const),
    ),
  )
  // The same words as on the pull request itself.
  const pulls = [...fixes.values()].includes("pull_request")
    ? (await listOpenPulls(db, orgId, { limit: Infinity }, now)).items
    : []
  const pullOf = (row: Check) => {
    const run = row.issue?.fixRuns[0]
    const pull = pulls.find(
      (item) => item.repoId === run?.repoId && item.number === run.prNumber,
    )
    return pull && !pull.merged && !pull.closed
      ? {
          number: pull.number,
          url: pull.url,
          ready: pull.ready,
          waitsFor: pull.waitsFor,
        }
      : null
  }
  const all = repos.map((repo) => {
    const checks = repo.mainBranchChecks
      .flatMap((row) => {
        const latest = storedRun(row.latest)
        if (!latest) return []
        const first = storedRun(row.first)
        const failing = row.state === "failing"
        const fix = fixes.get(row.id) ?? null
        return [
          {
            name: row.name,
            workflow: row.workflow,
            branch: row.branch,
            state: row.state,
            newerRunning: row.running && row.state !== "running",
            latest,
            failingSince: failing ? (first ?? latest) : null,
            step: row.step,
            errors: row.output,
            issueNumber: row.issue?.number ?? null,
            issueOpen: row.issue !== null && row.issue.status !== "closed",
            fix,
            fixedAt:
              fix === "next_run"
                ? (row.issue!.closedAt ?? row.issue!.updatedAt).toISOString()
                : null,
            pull: fix === "pull_request" ? pullOf(row) : null,
          },
        ]
      })
      .sort(
        (a, b) =>
          ORDER[a.state] - ORDER[b.state] ||
          Number(SETTLED.includes(a.fix)) - Number(SETTLED.includes(b.fix)) ||
          a.branch.localeCompare(b.branch) ||
          a.name.localeCompare(b.name),
      )
    const read = repo.mainBranchRead
    const failed = checks.filter((check) => check.state === "failing")
    const open = failed.filter((check) => !SETTLED.includes(check.fix))
    return {
      id: repo.id,
      fullName: repo.fullName,
      fixing: repo.fixingEnabled,
      app: repo.apps[0]?.app.slug ?? null,
      /** Where a fix is merged once green, without anybody pressing Merge. */
      mergesInto:
        landing(repo, null) === "merge_dev" ? repo.targetBranch : null,
      failing: open.length,
      settled: failed.length - open.length,
      checks,
      readAt: read?.readAt?.toISOString() ?? null,
      error: read?.error ?? null,
    }
  })
  all.sort(
    (a, b) =>
      Number(b.failing > 0) - Number(a.failing > 0) ||
      a.fullName.localeCompare(b.fullName),
  )
  return {
    failing: all.reduce((sum, repo) => sum + repo.failing, 0),
    settled: all.reduce((sum, repo) => sum + repo.settled, 0),
    repositories: onlyFailing
      ? all
          .filter((repo) => repo.failing > 0)
          .map((repo) => ({
            ...repo,
            checks: repo.checks.filter(
              (check) =>
                check.state === "failing" && !SETTLED.includes(check.fix),
            ),
          }))
      : all,
  }
}
