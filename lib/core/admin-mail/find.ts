import { toolQuestions } from "@/lib/core/admin-mail/line"
import { OF_LIVE_APP } from "@/lib/core/apps/live"
import { decisionLabel, pullHeldFor, shortRepo } from "@/lib/core/issues/labels"
import { listOpenPulls } from "@/lib/core/pulls/list"
import { storedPulls } from "@/lib/core/pulls/snapshot"
import { fixerFacts, issuesIn } from "@/lib/core/state/read"
import { paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import type { Prisma } from "@/lib/generated/prisma/client"
import { EVENT_DETAIL } from "@/lib/strings/admin-mail"
import { REASON } from "@/lib/strings/state"

import type { AdminEvent } from "./events"
import { pullLine } from "./line"
import { wishes, type Wish } from "./settings"

/**
 * Finds what happened from what is stored, once a minute, and puts it in the
 * outbox of the admins who want to hear of it. Nothing has to say that it
 * happened, so no way an issue can close or a pull request can merge is missed.
 */

/** How far back it looks: what Kaido did not see in time is still told. */
const LOOK_BACK_MS = 6 * 60 * 60_000
const INSTALL = "install"

type Found = {
  event: AdminEvent
  /** What it is once, however often it is found. */
  key: string
  at: Date
  orgId?: string
  issueId?: string
  title?: string
  detail?: string | null
  path?: string
}

type Source = {
  events: AdminEvent[]
  find(db: Db, from: Date): Promise<Found[]>
}

const live = (where: Prisma.IssueWhereInput): Prisma.IssueWhereInput => ({
  AND: [OF_LIVE_APP, where],
})

const WHAT = {
  id: true,
  orgId: true,
  outage: true,
  mainBranch: true,
} satisfies Prisma.IssueSelect

const pullKey = (repoId: string, number: number) => `${repoId}#${number}`

/** The pull requests merged since then, as far as Kaido had a part in them. */
export async function mergedPulls(db: Db, from: Date, orgId?: string) {
  const [fixes, runs] = await Promise.all([
    db.fixRun.findMany({
      where: {
        orgId,
        state: "merged",
        prNumber: { not: null },
        // One that waited for a person had finished before it was merged.
        updatedAt: { gte: from },
      },
      select: {
        orgId: true,
        repoId: true,
        prNumber: true,
        updatedAt: true,
        repo: { select: { fullName: true } },
      },
    }),
    db.pullRun.findMany({
      where: { orgId, state: "merged", finishedAt: { gte: from } },
      select: {
        orgId: true,
        repoId: true,
        prNumber: true,
        title: true,
        finishedAt: true,
        repo: { select: { fullName: true } },
      },
    }),
  ])
  const merged = new Map<string, Found & { title: string; path: string }>()
  const add = (
    row: { orgId: string; repoId: string; repo: { fullName: string } },
    number: number,
    at: Date,
    title?: string,
  ) => {
    const key = pullKey(row.repoId, number)
    merged.set(key, {
      event: "pull_merged",
      key: `pull_merged:${key}`,
      at,
      orgId: row.orgId,
      title: pullLine(row.repo.fullName, number, title),
      path: paths.pull(row.repoId, number),
    })
  }
  for (const run of fixes) add(run, run.prNumber!, run.updatedAt)
  for (const run of runs) add(run, run.prNumber, run.finishedAt!, run.title)
  return [...merged.values()]
}

const SOURCES: Source[] = [
  {
    events: ["issue_new", "outage_started", "main_failing"],
    async find(db, from) {
      const issues = await db.issue.findMany({
        where: live({ createdAt: { gte: from } }),
        select: { ...WHAT, createdAt: true },
      })
      return issues.map(({ id, orgId, outage, mainBranch, createdAt }) => ({
        event: outage
          ? "outage_started"
          : mainBranch
            ? "main_failing"
            : "issue_new",
        key: `created:${id}`,
        at: createdAt,
        orgId,
        issueId: id,
      }))
    },
  },
  {
    events: ["issue_reopened", "outage_started", "main_failing"],
    async find(db, from) {
      const issues = await db.issue.findMany({
        where: live({ status: { not: "closed" }, openedAt: { gte: from } }),
        select: { ...WHAT, openedAt: true, lastReportAt: true },
      })
      return issues.flatMap((issue): Found[] => {
        const at = issue.openedAt!
        const again = issue.outage || issue.mainBranch
        // Only moved to another app: a new failure is a report as well.
        if (again && issue.lastReportAt < at) return []
        return [
          {
            event: issue.outage
              ? "outage_started"
              : issue.mainBranch
                ? "main_failing"
                : "issue_reopened",
            key: `opened:${issue.id}:${at.getTime()}`,
            at,
            orgId: issue.orgId,
            issueId: issue.id,
          },
        ]
      })
    },
  },
  {
    events: ["issue_fixed", "issue_closed", "outage_over", "main_passing"],
    async find(db, from) {
      const issues = await db.issue.findMany({
        where: live({ status: "closed", closedAt: { gte: from } }),
        select: { ...WHAT, closedAt: true, closeReason: true },
      })
      return issues.map(({ closeReason, ...issue }) => {
        const event =
          closeReason === "recovered"
            ? "outage_over"
            : closeReason !== "fixed"
              ? "issue_closed"
              : issue.mainBranch
                ? "main_passing"
                : "issue_fixed"
        return {
          event,
          key: `closed:${issue.id}:${issue.closedAt!.getTime()}`,
          at: issue.closedAt!,
          orgId: issue.orgId,
          issueId: issue.id,
          detail:
            event === "issue_closed" && closeReason
              ? REASON[closeReason](null)
              : null,
        }
      })
    },
  },
  {
    events: ["report_added"],
    async find(db, from) {
      const reports = await db.report.findMany({
        where: {
          issue: live({}),
          // An outage or a failing branch counts itself, and says so already.
          channel: { not: "monitor" },
          AND: [
            {
              OR: [
                { createdAt: { gte: from } },
                { confirmedAt: { gte: from } },
              ],
            },
            { OR: [{ kind: "reply" }, { mergeKind: "auto_merged" }] },
          ],
        },
        select: {
          id: true,
          kind: true,
          createdAt: true,
          confirmedAt: true,
          issue: { select: { id: true, orgId: true } },
        },
      })
      return reports.map(({ id, kind, createdAt, confirmedAt, issue }) => ({
        event: "report_added",
        key: `report:${id}`,
        at: confirmedAt ?? createdAt,
        orgId: issue!.orgId,
        issueId: issue!.id,
        detail: EVENT_DETAIL[kind],
      }))
    },
  },
  {
    events: ["issue_triaged"],
    async find(db, from) {
      const verdicts = await db.verdict.findMany({
        where: {
          source: "ai",
          // That one is for you: another event.
          kind: { not: "human_review" },
          createdAt: { gte: from },
          issue: live({}),
        },
        select: {
          id: true,
          kind: true,
          closeReason: true,
          createdAt: true,
          repo: { select: { fullName: true } },
          duplicateOf: { select: { number: true } },
          waitsFor: { select: { number: true } },
          waitsForPull: true,
          waitsForRepo: { select: { fullName: true } },
          issue: { select: { id: true, orgId: true } },
        },
      })
      return verdicts.map(({ issue, repo, ...verdict }) => ({
        event: "issue_triaged",
        key: `verdict:${verdict.id}`,
        at: verdict.createdAt,
        orgId: issue.orgId,
        issueId: issue.id,
        detail: decisionLabel({
          kind: verdict.kind,
          repo: repo && shortRepo(repo.fullName),
          duplicateOf: verdict.duplicateOf?.number,
          waitsFor: verdict.waitsFor?.number,
          waitsForPull: pullHeldFor(verdict),
          closeReason: verdict.closeReason,
        }),
      }))
    },
  },
  {
    events: ["message_new"],
    async find(db, from) {
      const messages = await db.message.findMany({
        where: {
          from: { in: ["triage", "fixer", "forge"] },
          createdAt: { gte: from },
          OR: [{ issueId: null }, { issue: live({}) }],
        },
        select: {
          id: true,
          from: true,
          orgId: true,
          issueId: true,
          repoId: true,
          prNumber: true,
          createdAt: true,
          repo: { select: { fullName: true } },
        },
      })
      return messages.map((message) => ({
        event: "message_new",
        key: `message:${message.id}`,
        at: message.createdAt,
        orgId: message.orgId,
        detail:
          EVENT_DETAIL.from[message.from as keyof typeof EVENT_DETAIL.from],
        ...(message.issueId
          ? { issueId: message.issueId }
          : message.repo && message.repoId && message.prNumber
            ? {
                title: pullLine(message.repo.fullName, message.prNumber),
                path: paths.pull(message.repoId, message.prNumber),
              }
            : {}),
      }))
    },
  },
  {
    events: ["fix_started"],
    async find(db, from) {
      const runs = await db.fixRun.findMany({
        where: { startedAt: { gte: from }, issue: live({}) },
        select: { id: true, orgId: true, issueId: true, startedAt: true },
      })
      // A session that goes on starts again: once for each run.
      return runs.map((run) => ({
        event: "fix_started",
        key: `fix_started:${run.id}`,
        at: run.startedAt!,
        orgId: run.orgId,
        issueId: run.issueId,
      }))
    },
  },
  {
    events: ["fix_failed"],
    async find(db, from) {
      const runs = await db.fixRun.findMany({
        where: {
          state: "failed",
          finishedAt: { gte: from },
          issue: live({}),
        },
        select: { id: true, orgId: true, issueId: true, finishedAt: true },
      })
      return runs.map((run) => ({
        event: "fix_failed",
        key: `fix_failed:${run.id}:${run.finishedAt!.getTime()}`,
        at: run.finishedAt!,
        orgId: run.orgId,
        issueId: run.issueId,
      }))
    },
  },
  {
    events: ["pull_opened"],
    async find(db, from) {
      const rows = await db.pullRequestSnapshot.findMany({
        select: {
          repoId: true,
          items: true,
          repo: { select: { orgId: true, fullName: true } },
        },
      })
      return rows.flatMap(({ repoId, items, repo }) =>
        storedPulls(items)
          .filter((pull) => new Date(pull.createdAt) >= from)
          .map((pull) => ({
            event: "pull_opened" as const,
            key: `pull_opened:${pullKey(repoId, pull.number)}`,
            at: new Date(pull.createdAt),
            orgId: repo.orgId,
            title: pullLine(repo.fullName, pull.number, pull.title),
            path: paths.pull(repoId, pull.number),
          })),
      )
    },
  },
  { events: ["pull_merged"], find: (db, from) => mergedPulls(db, from) },
  {
    events: ["triage_run"],
    async find(db, from) {
      const runs = await db.reviewRun.findMany({
        where: { finishedAt: { gte: from }, issuesReviewed: { gt: 0 } },
        select: {
          id: true,
          orgId: true,
          finishedAt: true,
          issuesReviewed: true,
        },
      })
      return runs.map((run) => ({
        event: "triage_run",
        key: `triage_run:${run.id}`,
        at: run.finishedAt!,
        orgId: run.orgId,
        title: EVENT_DETAIL.issues(run.issuesReviewed),
        path: paths.issues(),
      }))
    },
  },
  {
    events: ["reporter_flagged"],
    async find(db, from) {
      const reporters = await db.reporter.findMany({
        where: { flaggedAt: { gte: from }, app: { archivedAt: null } },
        select: {
          id: true,
          flaggedAt: true,
          app: { select: { name: true, orgId: true } },
        },
      })
      return reporters.map(({ id, flaggedAt, app }) => ({
        event: "reporter_flagged",
        key: `flagged:${id}:${flaggedAt!.getTime()}`,
        at: flaggedAt!,
        orgId: app.orgId,
        title: app.name,
        path: paths.reporters(),
      }))
    },
  },
  {
    events: ["admin_added"],
    async find(db, from) {
      const users = await db.user.findMany({
        where: { createdAt: { gte: from } },
        select: { id: true, name: true, createdAt: true },
      })
      return users.map((user) => ({
        event: "admin_added",
        key: `admin:${user.id}`,
        at: user.createdAt,
        title: user.name,
        path: paths.settings("admins"),
      }))
    },
  },
]

type Asking = Omit<Found, "key" | "at">

/** What asks for a person in an organization now, by what it asks. */
async function askingIn(
  db: Db,
  orgId: string,
  now: Date,
): Promise<Map<string, Asking>> {
  const [issues, pulls] = await Promise.all([
    issuesIn(db, orgId, ["needs_you"], now),
    // What the card of an issue asks already is counted there.
    listOpenPulls(
      db,
      orgId,
      { needsYou: true, apart: true, hideMerged: true, limit: 1000 },
      now,
    ),
  ])
  const calls = await toolQuestions(db, issues)
  return new Map<string, Asking>([
    ...[...issues].map(
      ([id, { reason }]) =>
        [
          `issue:${id}:${reason}`,
          {
            event: "issue_needs_you",
            orgId,
            issueId: id,
            detail: calls.get(id) ?? REASON[reason](null),
          },
        ] as const,
    ),
    ...pulls.items.map(
      (pull) =>
        [
          `pull:${pullKey(pull.repoId, pull.number)}:${pull.at.reason}`,
          {
            event: "pull_needs_you",
            orgId,
            title: pullLine(pull.repo, pull.number, pull.title),
            detail: REASON[pull.at.reason](null),
            path: paths.pull(pull.repoId, pull.number),
          },
        ] as const,
    ),
  ])
}

/** Why the fixer starts nothing now. */
async function fixerAsking(db: Db, now: Date): Promise<Map<string, Asking>> {
  const { pause, signedOut } = await fixerFacts(db, now)
  const why = signedOut ? "signed_out" : (pause?.reason ?? null)
  return new Map(
    why
      ? [
          [
            `fixer:${why}`,
            {
              event: "fixer_stopped",
              title: EVENT_DETAIL.fixer[why],
              path: paths.settings("fixer"),
            },
          ],
        ]
      : [],
  )
}

function rowsFor(found: Found[], wanted: ReadonlyMap<AdminEvent, Wish[]>) {
  return found.flatMap(({ at, ...one }) =>
    (wanted.get(one.event) ?? [])
      .filter(({ since }) => at >= since)
      .map(({ userId }) => ({ ...one, userId })),
  )
}

type Wanted = ReadonlyMap<AdminEvent, Wish[]>

const queue = (
  tx: Pick<Db, "adminMail">,
  found: Found[],
  wanted: Wanted,
  now: Date,
) =>
  tx.adminMail.createMany({
    data: rowsFor(found, wanted).map((row) => ({
      ...row,
      createdAt: now,
      nextAttemptAt: now,
    })),
    skipDuplicates: true,
  })

/**
 * Some things have no moment of their own: they are so or not. Those that were
 * not at the last look are news. The first look only remembers what there is.
 */
async function watch(
  db: Db,
  id: string,
  asking: ReadonlyMap<string, Asking>,
  wanted: Wanted,
  now: Date,
): Promise<void> {
  const before = await db.adminMailWatch.findUnique({ where: { id } })
  const keys = [...asking.keys()]
  const fresh = before
    ? [...asking].filter(([key]) => !before.asking.includes(key))
    : []
  if (before && fresh.length === 0 && before.asking.length === keys.length) {
    return
  }
  // Both or neither, so that nothing is lost or told twice.
  await db.$transaction(async (tx) => {
    await queue(
      tx,
      fresh.map(([key, one]) => ({
        ...one,
        key: `${key}:${now.getTime()}`,
        at: now,
      })),
      wanted,
      now,
    )
    await tx.adminMailWatch.upsert({
      where: { id },
      create: { id, asking: keys },
      update: { asking: keys },
    })
  })
}

/** One that fails must not keep the others from being told. */
async function apart(name: string, work: () => Promise<unknown>) {
  try {
    await work()
  } catch (error) {
    console.error(
      `[admin-mail] could not look for ${name}`,
      error instanceof Error ? error.name : "error",
    )
  }
}

export async function findEvents(db: Db, now: Date): Promise<void> {
  const wanted = await wishes(db)
  const wants = (events: AdminEvent[]) =>
    events.flatMap((event) => wanted.get(event) ?? [])
  const earliest = now.getTime() - LOOK_BACK_MS

  for (const { events, find } of SOURCES) {
    const since = wants(events).map((wish) => wish.since.getTime())
    if (since.length === 0) continue
    const from = new Date(Math.max(earliest, Math.min(...since)))
    await apart(events[0]!, async () =>
      queue(db, await find(db, from), wanted, now),
    )
  }

  const watched: string[] = []
  if (wants(["issue_needs_you", "pull_needs_you"]).length > 0) {
    const orgs = await db.organization.findMany({ select: { id: true } })
    for (const { id } of orgs) {
      watched.push(id)
      await apart("issue_needs_you", async () =>
        watch(db, id, await askingIn(db, id, now), wanted, now),
      )
    }
  }
  if (wants(["fixer_stopped"]).length > 0) {
    watched.push(INSTALL)
    await apart("fixer_stopped", async () =>
      watch(db, INSTALL, await fixerAsking(db, now), wanted, now),
    )
  }
  // Nobody listens there: what is new later starts from what there is then.
  await db.adminMailWatch.deleteMany({ where: { id: { notIn: watched } } })
}
