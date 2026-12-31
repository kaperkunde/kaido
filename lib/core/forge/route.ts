import { LIVE } from "@/lib/core/apps/live"
import { embedSafely } from "@/lib/core/embeddings/safe"
import { lockApp } from "@/lib/core/intake/ingest"
import { exactIssue } from "@/lib/core/intake/exact"
import { nearestIssue } from "@/lib/core/intake/match"
import { withIssueLock } from "@/lib/core/issues/lock"
import { moveReports } from "@/lib/core/issues/move-reports"
import { kaidoJobs } from "@/lib/core/jobs"
import { notifyWatchers } from "@/lib/core/notify"
import { rememberApp } from "@/lib/core/outages/monitors"
import { countCollapsed } from "@/lib/core/reporters/flood"
import { appFor } from "@/lib/core/repos/links"
import { chooseApp, type AppChoice } from "@/lib/core/review/route-app"
import { trustedReports } from "@/lib/core/trust/evaluate"
import type { Db, DbTx } from "@/lib/db"
import type { App } from "@/lib/generated/prisma/client"
import {
  forgeNames,
  routingActivity,
  routingReasons,
} from "@/lib/strings/forge"

import { withLock } from "./lock"

/**
 * The job that gives an outage's new issue its app: asking the model takes too
 * long for whoever reports it. What arises in a repository needs none
 * (`appFor`), but for issues that an earlier version of Kaido left waiting.
 */

export const ROUTE_SCOPE = "route:"

export async function queueRouting(db: Db, issueId: string): Promise<void> {
  await kaidoJobs(db).enqueue({
    scope: `${ROUTE_SCOPE}${issueId}`,
    source: "route",
    reason: "new issue",
  })
}

const load = (db: Db, id: string) =>
  db.issue.findUnique({
    where: { id },
    include: {
      reports: { orderBy: { createdAt: "asc" } },
      watchers: true,
      forgeRepo: { include: { connection: { select: { provider: true } } } },
    },
  })
type Held = NonNullable<Awaited<ReturnType<typeof load>>>

/** The issue as it reads now, so an edit or a reply before this counts. */
function words(issue: Held): { title: string; body: string } {
  const [first, ...rest] = issue.reports.map((report) => report.text)
  const [title = "", ...body] = (first ?? "").split("\n\n")
  return { title, body: [body.join("\n\n"), ...rest].join("\n\n").trim() }
}

async function choose(db: Db, issue: Held, apps: App[]): Promise<AppChoice> {
  const [only] = apps as [App, ...App[]]
  const choice: AppChoice =
    apps.length === 1
      ? { sure: true, appId: only.id, reason: "" }
      : await chooseApp(db, { orgId: issue.orgId, apps, ...words(issue) })
  if (!choice.sure) return choice
  const author = await db.reporter.findUnique({
    where: { id: issue.reports[0]?.reporterId ?? "" },
  })
  const blocked =
    author &&
    (await db.reporter.findFirst({
      where: {
        appId: choice.appId,
        externalId: author.externalId,
        blockedAt: { not: null },
      },
    }))
  return blocked
    ? {
        sure: false,
        suggestedAppId: choice.appId,
        reason: routingReasons.blocked,
      }
    : choice
}

type Merged = { number: number; issueId: string; tell: string | null }

/** Moves everything into the issue that already covers it. */
async function mergeInto(
  tx: DbTx,
  issue: Held,
  targetId: string,
  similarity: number,
  now: Date,
): Promise<Merged> {
  const [first] = issue.reports
  await tx.report.updateMany({
    where: { issueId: issue.id },
    data: { issueId: targetId },
  })
  if (first) {
    await tx.report.update({
      where: { id: first.id },
      data: { mergeKind: "auto_merged", similarity },
    })
  }
  const watchers = await tx.watcher.findMany({ where: { issueId: issue.id } })
  let tell: string | null = null
  for (const { reporterId, channel, createdAt } of watchers) {
    const key = { issueId: targetId, reporterId }
    const found = await tx.watcher.findUnique({
      where: { issueId_reporterId: key },
    })
    if (found) continue
    await tx.watcher.create({ data: { ...key, channel, createdAt } })
    if (reporterId === first?.reporterId) tell = reporterId
  }
  // First, so that its forge number is free for the target.
  await tx.issue.delete({ where: { id: issue.id } })
  const target = await tx.issue.update({
    where: { id: targetId },
    data: { reportCount: { increment: issue.reportCount }, lastReportAt: now },
  })
  if (!target.forgeNumber) {
    await tx.issue.update({
      where: { id: targetId },
      data: {
        forgeRepoId: issue.forgeRepoId,
        forgeNumber: issue.forgeNumber,
        forgeUrl: issue.forgeUrl,
      },
    })
  }
  if (first) {
    const reporter = await tx.reporter.findUniqueOrThrow({
      where: { id: first.reporterId },
    })
    await countCollapsed(tx, reporter, now)
  }
  return { number: target.number, issueId: targetId, tell }
}

async function apply(
  db: Db,
  issue: Held,
  apps: App[],
  choice: AppChoice,
  now: Date,
): Promise<string> {
  const provider = issue.forgeRepo?.connection.provider
  const label = issue.mainBranch
    ? routingActivity.mainBranch
    : issue.outage
      ? routingActivity.outage
      : `${provider ? forgeNames[provider] : "Repository"} issue #${issue.forgeNumber}`
  const note = (tx: DbTx, issueId: string, body: string) =>
    tx.activityEntry.create({
      data: { issueId, type: "status", body, createdAt: now },
    })

  if (!choice.sure) {
    const suggested = apps.find((app) => app.id === choice.suggestedAppId)
    await db.$transaction(async (tx) => {
      await tx.issue.update({
        where: { id: issue.id },
        data: {
          appRouting: false,
          appSuggestedId: suggested?.id ?? null,
          appReason: choice.reason,
          ...(issue.status === "new"
            ? { status: "waiting_review" as const }
            : {}),
        },
      })
      await note(
        tx,
        issue.id,
        routingActivity.waiting(label, choice.reason, suggested?.name ?? null),
      )
    })
    return "waiting for a person"
  }

  // With no app left on the repository it stays where it was held.
  const app = apps.find((row) => row.id === choice.appId)
  const appId = app?.id ?? issue.appId
  const open = issue.status !== "closed"
  // Matching works per app, so it happens now that there is one.
  const first = issue.reports[0]?.text
  // As at intake: a trusted request and a confidential issue stay on their own.
  const ownIssue =
    issue.confidential ||
    (await trustedReports(db, { ...issue, appId })).length > 0
  // The same text as a report the app has needs no model.
  // What Kaido made itself keeps its own issue, whatever it resembles.
  const text = open && !issue.mainBranch && !issue.outage ? first : undefined
  const copy =
    app && text && !ownIssue ? await exactIssue(db, { appId, text, now }) : null
  const embedded = text && !copy ? await embedSafely(text) : null
  const chosen = app
    ? routingActivity.chosen(label, app.name, choice.reason)
    : routingActivity.unlinked(label)

  const merged = await db.$transaction(async (tx) => {
    await lockApp(tx, appId)
    if (appId !== issue.appId) await moveReports(tx, issue, appId, now)
    const exact = text ? await exactIssue(tx, { appId, text, now }) : null
    const match = exact
      ? { issueId: exact.issueId, similarity: 1 }
      : embedded
        ? await nearestIssue(tx, {
            appId,
            vector: embedded.vector,
            provider: embedded.provider,
            now,
          })
        : null
    if (
      match &&
      app &&
      !ownIssue &&
      (exact || match.similarity >= app.dedupeHigh)
    ) {
      const done = await mergeInto(
        tx,
        issue,
        match.issueId,
        match.similarity,
        now,
      )
      await note(tx, done.issueId, chosen)
      return done
    }
    const maybe = match && app && (exact || match.similarity >= app.dedupeLow)
    await tx.issue.update({
      where: { id: issue.id },
      data: {
        appId,
        appUndecided: false,
        appRouting: false,
        appSuggestedId: null,
        appReason: null,
        maybeDuplicateOfId: maybe ? match.issueId : null,
      },
    })
    if (issue.outage) await rememberApp(tx, issue.id, appId, false)
    await note(tx, issue.id, chosen)
    return null
  })
  // An imported issue joining another is not news to anyone.
  const imported = Boolean(
    (issue.reports[0]?.metadata as { imported?: boolean } | null)?.imported,
  )
  if (merged?.tell && !imported) {
    await notifyWatchers(db, {
      issueId: merged.issueId,
      kind: "merged",
      body: `We've added this to #${merged.number}.`,
      reporterIds: [merged.tell],
    })
  }
  return merged ? `added to #${merged.number}` : "app chosen"
}

export async function routeIssue(
  db: Db,
  issueId: string,
  now: Date,
): Promise<string> {
  const issue = await load(db, issueId)
  if (!issue?.appRouting) return "nothing to choose"
  const repoId =
    issue.forgeRepoId ?? (issue.mainBranch ? issue.reports[0]?.repoId : null)
  // An outage came from no repository: any of the apps can be it.
  const apps = issue.outage
    ? await db.app.findMany({
        where: { ...LIVE, orgId: issue.orgId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      })
    : [repoId ? await appFor(db, repoId) : null].filter((app) => app !== null)
  // Outside the locks: a person need not wait for the model to choose first.
  const choice: AppChoice = apps.length
    ? await choose(db, issue, apps)
    : { sure: true, appId: issue.appId, reason: "" }

  const key = issue.outage
    ? `route:${issue.id}`
    : `inlet:${repoId}:${issue.forgeNumber}`
  return withLock(key, () =>
    withIssueLock(issueId, async () => {
      const current = await load(db, issueId)
      // A person was quicker.
      if (!current?.appRouting) return "nothing to choose"
      return apply(db, current, apps, choice, now)
    }),
  )
}
