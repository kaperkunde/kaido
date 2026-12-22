import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Decider } from "@/lib/core/contracts/seams"
import { embedSafely } from "@/lib/core/embeddings/safe"
import { nearestIssue } from "@/lib/core/intake/match"
import { appUses } from "@/lib/core/repos/links"
import type { Db } from "@/lib/db"
import { forgeErrors, routingActivity } from "@/lib/strings/forge"

import { withIssueLock } from "./lock"

/** A person says which of a shared repository's apps an issue belongs to. */

const ACTIVE_FIX = [
  "queued",
  "starting",
  "session_running",
  "blocked",
  "branch_pushed",
  "pr_open",
  "waiting_ci",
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

/** The apps the issue can go to: none when it did not come from a repository. */
export async function appChoices(
  db: Db,
  issue: { id: string; appId: string; forgeRepoId: string | null },
): Promise<{ id: string; slug: string; name: string }[]> {
  const repoId = await repoOf(db, issue)
  if (!repoId) return []
  return db.app.findMany({
    where: { repos: { some: { repoId } } },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: { id: true, slug: true, name: true },
  })
}

export type AppChoiceView = {
  undecided: boolean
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
    appId: string
    forgeRepoId: string | null
    appUndecided: boolean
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
    suggested:
      apps.find((app) => app.id === issue.appSuggestedId)?.slug ?? null,
    reason: issue.appReason,
    apps: others.map(({ slug, name }) => ({ slug, name })),
  }
}

export async function setIssueApp(
  db: Db,
  input: { issueId: string; appId: string; by: Decider; now: Date },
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
      where: { id: appId, orgId: issue.orgId },
    })
    if (!app || !repoId || !(await appUses(db, appId, repoId))) {
      return fail("INVALID", forgeErrors.noOtherApp, { field: "app" })
    }
    // What the first app's own users sent must not travel along.
    if (
      moving &&
      (issue.reports.some(
        (report) => report.channel !== "forge" || report.repoId !== repoId,
      ) ||
        issue.watchers.some(
          (watcher) =>
            watcher.channel === "email" || watcher.channel === "webhook",
        ))
    ) {
      return fail("CONFLICT", forgeErrors.otherReports)
    }

    const open = issue.status !== "closed"
    // Matching works per app, so it happens now that there is one.
    const first = issue.reports[0]?.text
    const embedded = open && first ? await embedSafely(first) : null
    const match = embedded
      ? await nearestIssue(db, {
          appId,
          vector: embedded.vector,
          provider: embedded.provider,
          now,
        })
      : null
    const maybe =
      match && match.issueId !== issueId && match.similarity >= app.dedupeLow
        ? match.issueId
        : null

    await db.$transaction(async (tx) => {
      if (moving) {
        const ids = new Set([
          ...issue.reports.map((report) => report.reporterId),
          ...issue.watchers.map((watcher) => watcher.reporterId),
        ])
        for (const oldId of ids) {
          const old = await tx.reporter.findUniqueOrThrow({
            where: { id: oldId },
          })
          const count = issue.reports.filter(
            (report) => report.reporterId === oldId,
          ).length
          const key = { appId, externalId: old.externalId }
          const next = await tx.reporter.upsert({
            where: { appId_externalId: key },
            create: {
              ...key,
              email: old.email,
              emailVerifiedAt: old.emailVerifiedAt,
              forgeLogin: old.forgeLogin,
              trust: old.trust,
              reportCount: count,
              createdAt: now,
              lastSeenAt: old.lastSeenAt,
            },
            update: { reportCount: { increment: count } },
          })
          await tx.reporter.update({
            where: { id: oldId },
            data: { reportCount: { decrement: count } },
          })
          await tx.report.updateMany({
            where: { issueId, reporterId: oldId },
            data: { appId, reporterId: next.id },
          })
          await tx.watcher.updateMany({
            where: { issueId, reporterId: oldId },
            data: { reporterId: next.id },
          })
        }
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
          appSuggestedId: null,
          appReason: null,
          maybeDuplicateOfId: maybe,
          // The reviewer looks at it with this app's rules.
          ...(open ? { status: "new" as const, lastReviewedAt: null } : {}),
        },
      })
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
