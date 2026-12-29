import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { LIVE } from "@/lib/core/apps/live"
import type { Decider } from "@/lib/core/contracts/seams"
import { embedSafely } from "@/lib/core/embeddings/safe"
import { exactIssue } from "@/lib/core/intake/exact"
import { nearestIssue } from "@/lib/core/intake/match"
import { rememberApp } from "@/lib/core/outages/monitors"
import type { Db } from "@/lib/db"
import type { Prisma } from "@/lib/generated/prisma/client"
import { forgeErrors, routingActivity } from "@/lib/strings/forge"

import { withIssueLock } from "./lock"
import { moveReports } from "./move-reports"

/** A person says which of a shared repository's apps an issue belongs to. */

/** An issue with such a run stays where it is. */
export const ACTIVE_FIX = [
  "queued",
  "starting",
  "session_running",
  "blocked",
  "branch_pushed",
  "pr_open",
  "waiting_ci",
  "waiting_outside",
] as const

/** The repository the issue came from, or has its copy on. */
async function repoOf(
  db: Db,
  issue: { id: string; forgeRepoId: string | null },
): Promise<string | null> {
  if (issue.forgeRepoId) return issue.forgeRepoId
  const report = await db.report.findFirst({
    where: { issueId: issue.id, channel: "forge", repoId: { not: null } },
    orderBy: { createdAt: "asc" },
  })
  return report?.repoId ?? null
}

/**
 * The apps the issue can go to: any for an outage, else those of its
 * repository, and none when it did not come from one. While nobody knows its
 * app there is always something to choose: any, where its repository has none.
 */
export async function appChoices(
  db: Db,
  issue: {
    id: string
    orgId: string
    appId: string
    forgeRepoId: string | null
    outage: boolean
    appUndecided: boolean
  },
): Promise<{ id: string; slug: string; name: string }[]> {
  const live = (where: Prisma.AppWhereInput) =>
    db.app.findMany({
      where: { ...LIVE, orgId: issue.orgId, ...where },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: { id: true, slug: true, name: true },
    })
  if (issue.outage) return live({})
  const repoId = await repoOf(db, issue)
  const own = repoId ? await live({ repos: { some: { repoId } } }) : []
  return own.length === 0 && issue.appUndecided ? live({}) : own
}

export type AppChoiceView = {
  undecided: boolean
  /** The reviewer has yet to answer; a person may choose first. */
  choosing: boolean
  /** Slug of the app the reviewer suggests. */
  suggested: string | null
  reason: string | null
  /** The apps to pick from; the issue's own is left out once it is chosen. */
  apps: { slug: string; name: string }[]
}

/** Null when there is nothing to choose. */
export async function appChoiceOf(
  db: Db,
  issue: {
    id: string
    orgId: string
    appId: string
    forgeRepoId: string | null
    outage: boolean
    appUndecided: boolean
    appRouting: boolean
    appSuggestedId: string | null
    appReason: string | null
  },
): Promise<AppChoiceView | null> {
  const apps = await appChoices(db, issue)
  const others = apps.filter(
    (app) => issue.appUndecided || app.id !== issue.appId,
  )
  if (others.length === 0) return null
  return {
    undecided: issue.appUndecided,
    choosing: issue.appRouting,
    suggested:
      apps.find((app) => app.id === issue.appSuggestedId)?.slug ?? null,
    reason: issue.appReason,
    apps: others.map(({ slug, name }) => ({ slug, name })),
  }
}

/** From the first app's own users, whatever repository it is about. */
const ownUsers = (
  issue: {
    reports: { channel: string; repoId: string | null }[]
    watchers: { channel: string }[]
  },
  repoId: string | null,
  /** A person moves the work: what the team itself asked for goes with it. */
  moves: boolean,
) =>
  issue.reports.some(
    (report) =>
      report.channel !== "monitor" &&
      !(moves && report.channel === "admin") &&
      (report.channel !== "forge" || report.repoId !== repoId),
  ) ||
  issue.watchers.some(
    (watcher) => watcher.channel === "email" || watcher.channel === "webhook",
  )

/** Whether an issue holds what must not go to another app. */
export async function staysWithApp(db: Db, issueId: string): Promise<boolean> {
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: issueId },
    include: { reports: true, watchers: true },
  })
  return (
    issue.appUndecided ||
    issue.outage ||
    issue.mainBranch ||
    ownUsers(issue, await repoOf(db, issue), true)
  )
}

export const setIssueApp = (
  db: Db,
  input: { issueId: string; appId: string; by: Decider; now: Date },
) => place(db, input, false)

/** Also to an app that does not use the repository it came from. */
export const moveToApp = (
  db: Db,
  input: { issueId: string; appId: string; by: Decider; now: Date },
) => place(db, input, true)

async function place(
  db: Db,
  input: { issueId: string; appId: string; by: Decider; now: Date },
  /** A person moves the work, so the app need not use its repository. */
  anywhere: boolean,
): Promise<Result<{ already: boolean }>> {
  const { issueId, appId, by, now } = input
  return withIssueLock(issueId, async () => {
    const issue = await db.issue.findUnique({
      where: { id: issueId },
      include: {
        app: true,
        reports: { orderBy: { createdAt: "asc" } },
        watchers: true,
      },
    })
    if (!issue) return fail("NOT_FOUND", forgeErrors.noIssue)
    const moving = issue.appId !== appId
    if (!moving && !issue.appUndecided) return ok({ already: true })

    const running = await db.fixRun.count({
      where: { issueId, state: { in: [...ACTIVE_FIX] } },
    })
    if (issue.status === "fix_running" || running > 0) {
      return fail("CONFLICT", forgeErrors.busy)
    }
    const repoId = await repoOf(db, issue)
    const app = await db.app.findFirst({
      where: { ...LIVE, id: appId, orgId: issue.orgId },
    })
    const fits =
      anywhere ||
      (await appChoices(db, issue)).some((choice) => choice.id === appId)
    if (!app || !fits) {
      return fail("INVALID", forgeErrors.noOtherApp, { field: "app" })
    }
    // What the first app's own users sent must not travel along.
    if (moving && ownUsers(issue, repoId, anywhere)) {
      return fail("CONFLICT", forgeErrors.otherReports)
    }

    const open = issue.status !== "closed"
    // Matching works per app, so it happens now that there is one. An outage
    // is never matched.
    const first = issue.outage ? undefined : issue.reports[0]?.text
    // The same text as a report of that app needs no model.
    const exact =
      open && first ? await exactIssue(db, { appId, text: first, now }) : null
    const embedded = open && first && !exact ? await embedSafely(first) : null
    const match = exact
      ? { issueId: exact.issueId, similarity: 1 }
      : embedded
        ? await nearestIssue(db, {
            appId,
            vector: embedded.vector,
            provider: embedded.provider,
            now,
          })
        : null
    const maybe =
      match &&
      match.issueId !== issueId &&
      (exact || match.similarity >= app.dedupeLow)
        ? match.issueId
        : null

    await db.$transaction(async (tx) => {
      if (moving) {
        await moveReports(tx, issue, appId, now)
        // Duplicate hints do not cross apps.
        await tx.issue.updateMany({
          where: { maybeDuplicateOfId: issueId },
          data: { maybeDuplicateOfId: null },
        })
      }
      await tx.issue.update({
        where: { id: issueId },
        data: {
          appId,
          appUndecided: false,
          appRouting: false,
          // Triage has it again, with this app's rules.
          ...(moving ? { fixerSince: null, openedAt: now } : {}),
          appSuggestedId: null,
          appReason: null,
          maybeDuplicateOfId: maybe,
          // The reviewer looks at it with this app's rules.
          ...(open ? { status: "new" as const, lastReviewedAt: null } : {}),
        },
      })
      if (issue.outage) await rememberApp(tx, issueId, appId, true)
      await tx.verdict.updateMany({
        where: { issueId, state: "awaiting_review" },
        data: { state: "replaced" },
      })
      await tx.activityEntry.create({
        data: {
          issueId,
          type: "status",
          authorId: by.userId,
          authorName: by.name,
          body: issue.appUndecided
            ? routingActivity.picked(app.name, by.name)
            : routingActivity.moved(issue.app.name, app.name, by.name),
          createdAt: now,
        },
      })
    })
    return ok({ already: false })
  })
}
