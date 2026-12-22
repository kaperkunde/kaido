import type { ForgeComment, ForgeIssue } from "@/lib/core/contracts/forge"
import { ingestReport } from "@/lib/core/intake/ingest"
import { notifyWatchers } from "@/lib/core/notify"
import type { Db } from "@/lib/db"
import type { App, Repo } from "@/lib/generated/prisma/client"
import { forgeActivity } from "@/lib/strings/forge"

import { withLock } from "./lock"
import { isKaidos } from "./marker"

/** Forge issues and comments coming in. */

export type InletRepo = Repo & { app: App }

export type InletAction = "opened" | "edited" | "reopened" | "closed" | "polled"

export type InletResult =
  "ingested" | "replied" | "updated" | "closed" | "reopened" | "ignored"

const TEXT_MAX = 8000
const CLOSED_NOTICE = "This was closed on the forge."

const reportText = (issue: ForgeIssue) =>
  `${issue.title}\n\n${issue.body}`.trim().slice(0, TEXT_MAX)

/** The GitHub App's own account, whose writing is never a report. */
async function isOwnLogin(db: Db, login: string): Promise<boolean> {
  const app = await db.githubApp.findUnique({ where: { id: "install" } })
  return login.toLowerCase() === `${app?.slug}[bot]`.toLowerCase()
}

/** The Kaido issue behind a forge issue: its source, or its copy. */
async function findLinked(db: Db, repoId: string, number: number) {
  const source = await db.report.findUnique({
    where: { repoId_forgeRef: { repoId, forgeRef: `issue:${number}` } },
    include: { issue: true },
  })
  const copy = await db.issue.findUnique({
    where: {
      forgeRepoId_forgeNumber: { forgeRepoId: repoId, forgeNumber: number },
    },
  })
  return { source, copy, issue: copy ?? source?.issue ?? null }
}

/** What the forge last did to an issue's copy, as recorded on the issue. */
export async function lastForgeState(
  db: Db,
  issueId: string,
): Promise<{ body: string; createdAt: Date } | null> {
  return db.activityEntry.findFirst({
    where: {
      issueId,
      type: "status",
      body: {
        in: [
          forgeActivity.closed,
          forgeActivity.closedByKaido,
          forgeActivity.reopened,
        ],
      },
    },
    orderBy: { createdAt: "desc" },
    select: { body: true, createdAt: true },
  })
}

async function closeFromForge(
  db: Db,
  issueId: string,
  now: Date,
): Promise<boolean> {
  // A running fix closes the issue itself when its pull request lands.
  const { count } = await db.issue.updateMany({
    where: { id: issueId, status: { notIn: ["closed", "fix_running"] } },
    data: { status: "closed", closeReason: "fixed", closedAt: now },
  })
  if (count === 0) return false
  await db.activityEntry.create({
    data: {
      issueId,
      type: "status",
      body: forgeActivity.closed,
      createdAt: now,
    },
  })
  await notifyWatchers(db, { issueId, kind: "closed", body: CLOSED_NOTICE })
  return true
}

async function reopenFromForge(
  db: Db,
  issueId: string,
  now: Date,
): Promise<boolean> {
  const { count } = await db.issue.updateMany({
    where: { id: issueId, status: "closed" },
    data: { status: "open", closeReason: null, closedAt: null },
  })
  if (count === 0) return false
  await db.activityEntry.create({
    data: {
      issueId,
      type: "status",
      body: forgeActivity.reopened,
      createdAt: now,
    },
  })
  return true
}

/**
 * The state change a forge issue brings to its Kaido issue. A webhook says
 * what happened; the poll only sees the state, so it acts on a change.
 */
async function followState(
  db: Db,
  issueId: string,
  action: InletAction,
  issue: ForgeIssue,
  now: Date,
): Promise<InletResult> {
  if (action === "closed") {
    return (await closeFromForge(db, issueId, now)) ? "closed" : "ignored"
  }
  if (action === "reopened") {
    return (await reopenFromForge(db, issueId, now)) ? "reopened" : "ignored"
  }
  if (action !== "polled") return "ignored"

  const last = await lastForgeState(db, issueId)
  const wasClosed =
    last !== null && last.body !== (forgeActivity.reopened as string)
  if (issue.state === "closed" && !wasClosed) {
    return (await closeFromForge(db, issueId, now)) ? "closed" : "ignored"
  }
  if (issue.state === "open" && wasClosed) {
    return (await reopenFromForge(db, issueId, now)) ? "reopened" : "ignored"
  }
  return "ignored"
}

export async function handleForgeIssue(
  db: Db,
  repo: InletRepo,
  action: InletAction,
  issue: ForgeIssue,
  now: Date = new Date(),
): Promise<InletResult> {
  return withLock(`inlet:${repo.id}:${issue.number}`, async () => {
    const linked = await findLinked(db, repo.id, issue.number)

    if (linked.issue) {
      // A forge issue merged in as a duplicate only adds its report: closing
      // it must not close the issue it was merged into.
      const changed = linked.copy
        ? await followState(db, linked.copy.id, action, issue, now)
        : "ignored"
      const { source } = linked
      const text = reportText(issue)
      if (source && !isKaidos(issue.body) && source.text !== text) {
        await db.report.update({
          where: { id: source.id },
          data: { text, needsEmbedding: true },
        })
        return changed === "ignored" ? "updated" : changed
      }
      return changed
    }

    if (action === "closed" || issue.state !== "open") return "ignored"
    if (isKaidos(issue.body)) return "ignored"
    if (issue.isBot && !repo.app.pullBotIssues) return "ignored"
    if (await isOwnLogin(db, issue.author)) return "ignored"

    const result = await ingestReport(db, {
      appId: repo.appId,
      channel: "forge",
      text: reportText(issue),
      reporter: { forgeLogin: issue.author },
      forge: {
        repoId: repo.id,
        ref: `issue:${issue.number}`,
        issueNumber: issue.number,
        url: issue.url,
      },
      now,
    })
    if (!result.ok || result.outcome === "already_received") return "ignored"
    await linkReport(db, repo.id, `issue:${issue.number}`, result.report)
    if (result.issue) {
      if (result.outcome === "new") {
        await db.issue.updateMany({
          where: { id: result.issue.id, forgeNumber: null },
          data: {
            forgeRepoId: repo.id,
            forgeNumber: issue.number,
            forgeUrl: issue.url,
          },
        })
      }
      const key = {
        issueId: result.issue.id,
        reporterId: result.report.reporterId,
      }
      await db.watcher.upsert({
        where: { issueId_reporterId: key },
        create: { ...key, channel: "forge" },
        update: {},
      })
      await db.watcher.updateMany({
        where: { ...key, channel: "none" },
        data: { channel: "forge" },
      })
    }
    return "ingested"
  })
}

/** Makes sure the report remembers where it came from. */
async function linkReport(
  db: Db,
  repoId: string,
  forgeRef: string,
  report: { id: string },
) {
  await db.report.updateMany({
    where: { id: report.id, forgeRef: null },
    data: { repoId, forgeRef },
  })
}

/** A comment by the reporter on an issue Kaido asked about is their reply. */
export async function handleForgeComment(
  db: Db,
  repo: InletRepo,
  number: number,
  comment: ForgeComment,
  now: Date = new Date(),
): Promise<InletResult> {
  return withLock(`inlet:${repo.id}:${number}`, async () => {
    if (isKaidos(comment.body) || !comment.body.trim()) return "ignored"
    if (comment.isBot && !repo.app.pullBotIssues) return "ignored"
    if (await isOwnLogin(db, comment.author)) return "ignored"

    const { issue } = await findLinked(db, repo.id, number)
    if (!issue || issue.status !== "waiting_reporter") return "ignored"
    const theirs = await db.report.findFirst({
      where: {
        issueId: issue.id,
        channel: "forge",
        reporter: { forgeLogin: comment.author },
      },
    })
    if (!theirs) return "ignored"
    const ref = `comment:${comment.id}`
    const seen = await db.report.findUnique({
      where: { repoId_forgeRef: { repoId: repo.id, forgeRef: ref } },
    })
    if (seen) return "ignored"

    const result = await ingestReport(db, {
      appId: repo.appId,
      channel: "forge",
      text: comment.body.slice(0, TEXT_MAX),
      reporter: { forgeLogin: comment.author },
      issueNumber: issue.number,
      forge: {
        repoId: repo.id,
        ref,
        issueNumber: number,
        url: issue.forgeUrl ?? "",
      },
      now,
    })
    if (!result.ok || result.outcome === "already_received") return "ignored"
    await linkReport(db, repo.id, ref, result.report)
    return "replied"
  })
}
