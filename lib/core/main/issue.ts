import { nextIssueNumber } from "@/lib/core/counters"
import { endPassed, stopFixRun } from "@/lib/core/fix/control"
import { liveRun } from "@/lib/core/fix/live"
import { untrustedNeedsPerson } from "@/lib/core/fix/origin"
import { BUSY_STATES, NOT_WAITING } from "@/lib/core/fix/states"
import { withIssueLock } from "@/lib/core/issues/lock"
import { notifyWatchers } from "@/lib/core/notify"
import { storedPulls } from "@/lib/core/pulls/snapshot"
import { appFor } from "@/lib/core/repos/links"
import { giveCard } from "@/lib/core/review/card"
import { apply } from "@/lib/core/review/execute"
import type { Db } from "@/lib/db"
import {
  Prisma,
  type App,
  type Issue,
  type MainBranchCheck,
  type Repo,
} from "@/lib/generated/prisma/client"
import { MAIN, MAIN_ISSUE } from "@/lib/strings/main"
import { NOTICES } from "@/lib/strings/review"

import {
  endedBefore,
  MAIN_REPORTER,
  setupFailure,
  storedRun,
  type StoredRun,
} from "./checks"

/**
 * The one issue of a workflow that fails on a main branch. Kaido fixes it by
 * itself, once for each time it breaks and only where nobody seems to be on it.
 * Else it waits for a person, with the fix suggested. It closes by itself once
 * the workflow passes.
 */

const MINUTE = 60_000
/** A failure that the next run clears within this makes no issue. */
export const BLIP_MS = 10 * MINUTE
/** A newer run under way is waited for, but not longer than this. */
const PATIENCE_MS = 60 * MINUTE
/** Who broke it often repairs it: they get this long before Kaido starts. */
const ALONE_MS = 30 * MINUTE
/** So long after it broke, a pull request opened since may be its repair. */
const REPAIR_MS = 120 * MINUTE
/** A new failure this soon after it closed goes on in the same issue. */
const SAME_ISSUE_MS = 7 * 24 * 60 * MINUTE
/** A pull request this new may not be in the list yet. */
const LISTED_MS = 15 * MINUTE

type Failing = MainBranchCheck & { latestRun: StoredRun; firstRun: StoredRun }

const at = (run: StoredRun) => new Date(run.finishedAt)

const titleOf = (repo: Repo, check: MainBranchCheck) =>
  MAIN_ISSUE.title(check.name, check.branch, repo.fullName)

const factsOf = (repo: Repo, check: Failing) =>
  MAIN_ISSUE.facts({
    title: titleOf(repo, check),
    repo: repo.fullName,
    branch: check.branch,
    name: check.name,
    workflow: check.workflow,
    step: check.step,
    first: check.firstRun,
    latest: check.latestRun,
    output: check.output,
  })

const reportRef = (check: MainBranchCheck, number: number) =>
  `main:${check.id}:${number}`

function note(
  db: Db | Prisma.TransactionClient,
  issueId: string,
  body: string,
  now: Date,
) {
  return db.activityEntry.create({
    data: { issueId, type: "status", body, createdAt: now },
  })
}

const recorded = (
  db: Db | Prisma.TransactionClient,
  check: Failing,
  issueId: string,
) =>
  db.mainBranchCheck.update({
    where: { id: check.id },
    data: { issueId, recordedAt: at(check.latestRun) },
  })

async function create(
  db: Db,
  repo: Repo,
  check: Failing,
  app: App,
  now: Date,
): Promise<Issue> {
  return db.$transaction(async (tx) => {
    const reporter = await tx.reporter.upsert({
      where: { appId_externalId: { appId: app.id, externalId: MAIN_REPORTER } },
      create: {
        appId: app.id,
        externalId: MAIN_REPORTER,
        trust: "forge_account",
        reportCount: 1,
        createdAt: now,
        lastSeenAt: now,
      },
      update: { reportCount: { increment: 1 }, lastSeenAt: now },
    })
    const number = await nextIssueNumber(tx, repo.orgId)
    const issue = await tx.issue.create({
      data: {
        orgId: repo.orgId,
        appId: app.id,
        number,
        title: titleOf(repo, check),
        mainBranch: true,
        kind: "bug",
        reviewedKind: "bug",
        reportCount: 1,
        lastReportAt: now,
        createdAt: now,
      },
    })
    await tx.report.create({
      data: {
        appId: app.id,
        issueId: issue.id,
        reporterId: reporter.id,
        repoId: repo.id,
        channel: "forge",
        trust: "forge_account",
        text: factsOf(repo, check),
        mergeKind: "new",
        forgeRef: reportRef(check, number),
        createdAt: now,
      },
    })
    await tx.activityEntry.create({
      data: {
        issueId: issue.id,
        type: "created",
        body: MAIN_ISSUE.created,
        createdAt: now,
      },
    })
    await recorded(tx, check, issue.id)
    return issue
  })
}

/** The newest failure goes on the issue, in place of the one before. */
async function record(
  db: Db,
  repo: Repo,
  check: Failing,
  issue: Issue,
  line: string,
  now: Date,
): Promise<void> {
  await db.report.updateMany({
    where: { issueId: issue.id, forgeRef: reportRef(check, issue.number) },
    data: { text: factsOf(repo, check) },
  })
  await note(db, issue.id, line, now)
  await recorded(db, check, issue.id)
}

/**
 * Whether somebody already dealt with it for now: held it, or has a fix in a
 * pull request. The next failure asks again, but not past an open one.
 */
async function dealtWith(
  db: Db,
  repo: Repo,
  issue: Issue,
  failedAt: Date,
  now: Date,
): Promise<boolean> {
  const verdict = await db.verdict.findFirst({
    where: { issueId: issue.id, state: { not: "replaced" } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  })
  if (verdict?.kind === "hold" && verdict.createdAt >= failedAt) return true
  const run = await db.fixRun.findFirst({
    where: { issueId: issue.id, reproduceOnly: false },
    orderBy: [{ createdAt: "desc" }, { number: "desc" }],
  })
  const ended = run?.finishedAt ?? run?.updatedAt
  if (!run || !ended) return false
  if (run.state === "pr_open") return true
  if (run.state === "branch_only") return ended >= failedAt
  if (run.state !== "pr_for_human") return false
  if (now.getTime() - ended.getTime() < LISTED_MS) return true
  const list = await db.pullRequestSnapshot.findUnique({
    where: { repoId: repo.id },
  })
  return storedPulls(list?.items).some((pull) => pull.number === run.prNumber)
}

/**
 * Whether Kaido may fix it without a person: not where the app has every fix
 * approved, and not a second time, or after a person decided, since it broke.
 * Nor where somebody cancelled the jobs when they ran again.
 */
async function mayStart(
  db: Db,
  repo: Repo,
  check: Failing,
  app: App,
  issue: Issue | null,
): Promise<boolean> {
  if (!repo.fixingEnabled || app.alwaysReviewFixes) return false
  if (setupFailure(check.latestRun) === "cancelled") return false
  if (!issue) return true
  const since = { gte: at(check.firstRun) }
  const [runs, decided] = await Promise.all([
    db.fixRun.count({
      where: { issueId: issue.id, reproduceOnly: false, createdAt: since },
    }),
    db.verdict.count({
      where: { issueId: issue.id, source: "human", createdAt: since },
    }),
  ])
  return (
    runs + decided === 0 &&
    (await liveRun(db, issue.id)) === null &&
    (await untrustedNeedsPerson(db, issue.id)) === null
  )
}

/**
 * Whether somebody may be repairing it, by what Kaido knows without a session:
 * a newer run, a pull request opened since, or a fix for another failure on a
 * main branch of the repository, which often has the same cause. A pull request
 * may be about something else, so it only counts for a while: then the session
 * looks into it, and waits for it where it is the repair. Nobody repairs a
 * machine that could not be set up with a change to the code.
 */
async function somebodyOnIt(
  db: Db,
  repo: Repo,
  check: Failing,
  now: Date,
): Promise<boolean> {
  const brokeAt = at(check.firstRun)
  const age = now.getTime() - brokeAt.getTime()
  const setup = setupFailure(check.latestRun) !== null
  if (!setup && age < ALONE_MS) return true
  if (check.running && age < PATIENCE_MS) return true
  // Merged since the last run: the next one says whether that was all.
  const merged = Math.max(
    Date.parse(check.latestRun.startedAt),
    now.getTime() - PATIENCE_MS,
  )
  const others = await db.fixRun.count({
    where: {
      repoId: repo.id,
      reproduceOnly: false,
      issue: { mainBranch: true },
      ...(check.issueId && { issueId: { not: check.issueId } }),
      OR: [
        {
          state: {
            in: [
              "queued",
              ...BUSY_STATES.filter((state) => state !== "blocked"),
            ],
          },
          ...NOT_WAITING,
        },
        { state: "merged", finishedAt: { gt: new Date(merged) } },
      ],
    },
  })
  if (others > 0) return true
  if (setup || age >= REPAIR_MS) return false
  const list = await db.pullRequestSnapshot.findUnique({
    where: { repoId: repo.id },
  })
  const into = [check.branch, repo.baseBranch, repo.targetBranch]
  return storedPulls(list?.items).some(
    (pull) =>
      !pull.closed &&
      !pull.isBot &&
      // Anybody can open one from a fork.
      pull.ownBranch &&
      into.includes(pull.base) &&
      new Date(pull.createdAt) >= brokeAt,
  )
}

/** Fixes it, or puts it before a person, with the fix suggested where it is on. */
async function handOver(
  db: Db,
  repo: Repo,
  check: Failing,
  app: App,
  issue: Issue,
  now: Date,
): Promise<void> {
  // Its app is chosen first.
  if (issue.appUndecided || issue.status === "fix_running") return
  // It stays a person's until they press Resume.
  if (issue.heldAt) return
  const uses = await db.appRepo.count({
    where: { appId: issue.appId, repoId: repo.id },
  })
  const recommended =
    repo.fixingEnabled && uses > 0
      ? { kind: "fix" as const, repoId: repo.id }
      : undefined
  const last = await db.fixRun.findFirst({
    where: { issueId: issue.id, reproduceOnly: false },
    orderBy: [{ createdAt: "desc" }, { number: "desc" }],
  })
  const setup = setupFailure(check.latestRun)
  const reasoning = [
    last && (last.state === "failed" || last.state === "branch_only")
      ? MAIN_ISSUE.failedRun(last.number)
      : null,
    setup
      ? MAIN_ISSUE.setup[setup](check.step)
      : MAIN_ISSUE.reason(check.firstRun.finishedAt, check.step),
    recommended ? null : MAIN_ISSUE.off,
  ]
    .filter(Boolean)
    .join(" ")

  const asked = issue.status === "waiting_review"
  // Kaido's own words are kept up to date, a session's or a review's not.
  const waiting = asked
    ? await db.verdict.findFirst({
        where: {
          issueId: issue.id,
          state: "awaiting_review",
          fixerNote: null,
          reviewRunId: null,
        },
      })
    : null
  if (asked && !waiting) return
  if (!asked && (await dealtWith(db, repo, issue, at(check.latestRun), now))) {
    return
  }
  if (
    recommended &&
    (await mayStart(db, repo, check, app, issue)) &&
    !(await somebodyOnIt(db, repo, check, now))
  ) {
    const started = await apply(
      db,
      {
        issueId: issue.id,
        decision: { ...recommended, reasoning },
        source: "ai",
        now,
      },
      // Once opened again, the issue is still the fixer's.
      { replaceAwaiting: true, byFixer: true },
    )
    if (started.ok) return
  }
  if (waiting) {
    if (waiting.reasoning !== reasoning) {
      await db.verdict.update({
        where: { id: waiting.id },
        data: {
          reasoning,
          // Null: Kaido suggests to leave it, until there is more to do.
          recommended: recommended ?? Prisma.DbNull,
          ask: Prisma.DbNull,
        },
      })
      await giveCard(db, waiting.id)
    }
    return
  }
  const verdict = await db.verdict.create({
    data: {
      issueId: issue.id,
      source: "ai",
      kind: "human_review",
      recommended,
      reasoning,
      state: "awaiting_review",
      createdAt: now,
    },
  })
  await db.issue.update({
    where: { id: issue.id },
    data: { status: "waiting_review" },
  })
  await giveCard(db, verdict.id)
}

/** Whether a closed issue is the one to go on in. */
type Closed = "reopen" | "leave" | "new"

function afterClosing(check: Failing, issue: Issue): Closed {
  const closedAt = issue.closedAt ?? issue.updatedAt
  // A person let it be: until it passes, that holds.
  if (issue.closeReason !== "fixed") return "leave"
  if (endedBefore(check.latestRun, issue)) return "leave"
  return at(check.latestRun).getTime() - closedAt.getTime() > SAME_ISSUE_MS
    ? "new"
    : "reopen"
}

async function failing(
  db: Db,
  repo: Repo,
  check: Failing,
  now: Date,
): Promise<void> {
  const age = now.getTime() - at(check.firstRun).getTime()
  const settled = age >= BLIP_MS && (!check.running || age >= PATIENCE_MS)
  /** Kaido would fix it by itself, and leaves it to who is on it for now. */
  const leaves = async (app: App, issue: Issue | null) =>
    (await mayStart(db, repo, check, app, issue)) &&
    (await somebodyOnIt(db, repo, check, now))
  const start = async () => {
    const app = settled ? await appFor(db, repo.id) : null
    // An issue belongs to an app.
    if (!app || (await leaves(app, null))) return
    const issue = await create(db, repo, check, app, now)
    await withIssueLock(issue.id, () =>
      handOver(db, repo, check, app, issue, now),
    )
  }
  const { issueId } = check
  if (!issueId) return start()

  const next = await withIssueLock(issueId, async () => {
    const { app, ...found } = await db.issue.findUniqueOrThrow({
      where: { id: issueId },
      include: { app: true },
    })
    let issue: Issue = found
    // Nobody sees an archived app's: another app of the repository gets one.
    const elsewhere =
      app.archivedAt !== null &&
      !issue.appUndecided &&
      (await appFor(db, repo.id)) !== null
    if (issue.status === "closed") {
      const what = afterClosing(check, issue)
      if (what !== "reopen") return what
      if (!settled || check.running) return "leave"
      if (elsewhere) return "new"
      if (await leaves(app, issue)) return "leave"
      issue = await db.issue.update({
        where: { id: issueId },
        data: {
          status: "open",
          closeReason: null,
          closedAt: null,
          openedAt: now,
          lastReportAt: now,
        },
      })
      const line = MAIN_ISSUE.reopened(check.latestRun)
      await record(db, repo, check, issue, line, now)
    } else if (elsewhere) {
      return "new"
    } else if (check.recordedAt?.getTime() !== at(check.latestRun).getTime()) {
      const line = MAIN_ISSUE.again(check.latestRun)
      await record(db, repo, check, issue, line, now)
    }
    await handOver(db, repo, check, app, issue, now)
    return "leave"
  })
  if (next === "new") await start()
}

/**
 * It passes, or no longer exists: the issue closes and is off every list. A
 * session at work is let finish first, and this comes round again. One that
 * waits for a person, in the queue or for the fixer's usage is stopped, and one
 * that waited for just this has ended well. An open
 * pull request stays for a person to merge or close.
 * False: not yet.
 */
export async function closeMainIssue(
  db: Db,
  issueId: string,
  line: string,
  now: Date,
): Promise<boolean> {
  const closed = await withIssueLock(issueId, async () => {
    const issue = await db.issue.findUnique({ where: { id: issueId } })
    if (!issue || issue.status === "closed") return true
    const working = await db.fixRun.count({
      where: {
        issueId,
        state: { in: BUSY_STATES.filter((state) => state !== "blocked") },
        ...NOT_WAITING,
      },
    })
    if (working > 0) return false
    await db.issue.update({
      where: { id: issueId },
      data: {
        status: "closed",
        closeReason: "fixed",
        closedAt: now,
        appRouting: false,
      },
    })
    await db.verdict.updateMany({
      where: { issueId, state: "awaiting_review" },
      data: { state: "replaced" },
    })
    await note(db, issueId, line, now)
    // Nobody watches it unless a person merged somebody's report into it.
    await notifyWatchers(db, { issueId, kind: "fixed", body: NOTICES.fixed })
    return true
  })
  if (!closed) return false
  // Outside the lock: ending a run takes it too. A paused one ends by itself on
  // a closed issue (lib/core/fix/tick.ts), and one with a pull request goes on.
  const idle = await db.fixRun.findMany({
    where: {
      issueId,
      OR: [
        { state: "blocked" },
        { state: "queued", prNumber: null },
        // Waits for something else: a passing branch does not need it.
        { waitingForId: { not: null } },
        { waitingForIssueId: { not: null } },
        { waitingForPull: { not: null } },
        { waitingForTools: true },
        { state: "waiting_outside", prNumber: null },
      ],
    },
  })
  for (const run of idle) {
    // What it waited for has come: that is no fix that was stopped.
    if (run.outsideSince && !run.prNumber) await endPassed(db, run, now)
    else await stopFixRun(db, run.id, MAIN.by, now)
  }
  return true
}

/** Brings the issue in line with what was last read. */
export async function followCheck(
  db: Db,
  repo: Repo,
  check: MainBranchCheck,
  now: Date,
): Promise<void> {
  const latestRun = storedRun(check.latest)
  if (!latestRun) return
  if (check.state === "failing") {
    const firstRun = storedRun(check.first) ?? latestRun
    return failing(db, repo, { ...check, latestRun, firstRun }, now)
  }
  if (check.state !== "passing" || !check.issueId) return
  const closed = await closeMainIssue(
    db,
    check.issueId,
    MAIN_ISSUE.passed(latestRun),
    now,
  )
  if (!closed) return
  // One a person closed for another reason is done with: a new one next time.
  const issue = await db.issue.findUnique({ where: { id: check.issueId } })
  if (issue?.closeReason !== "fixed") {
    await db.mainBranchCheck.update({
      where: { id: check.id },
      data: { issueId: null },
    })
  }
}
