import type {
  ForgeComment,
  ForgeDeliveryFacts,
  ForgeIssue,
} from "@/lib/core/contracts/forge"
import { endApproval } from "@/lib/core/fix/end"
import { liveRun } from "@/lib/core/fix/live"
import { askToTryAgain, lastFix } from "@/lib/core/review/try-again"
import { addFixerComment, COMMENTS_MAX } from "@/lib/core/fix/comments"
import { PUSHED } from "@/lib/core/fix/returns"
import { LISTENING } from "@/lib/core/fix/states"
import { timelineOf } from "@/lib/core/fix/store"
import { ingestReport } from "@/lib/core/intake/ingest"
import { issueOfPull } from "@/lib/core/issues/hold"
import { notifyWatchers } from "@/lib/core/notify"
import { appsUsing } from "@/lib/core/repos/links"
import { foundBy } from "@/lib/core/review/card"
import { listedEntries } from "@/lib/core/trust/evaluate"
import { textHash, TRUSTED_TEXT_MAX } from "@/lib/core/trust/text"
import type { Db } from "@/lib/db"
import type {
  App,
  FixRun,
  ForgeProvider,
  Issue,
  Prisma,
  Report,
  Repo,
} from "@/lib/generated/prisma/client"
import { RESUME } from "@/lib/strings/fix"
import { forgeActivity, forgeNames, forgeStateLines } from "@/lib/strings/forge"

import { withLock } from "./lock"
import { isKaidos } from "./marker"
import { queueRouting } from "./route"

/** Forge issues and comments coming in. */

export type InletRepo = Repo & { connection: { provider: ForgeProvider } }

export type InletAction = "opened" | "edited" | "reopened" | "closed" | "polled"

export type InletResult =
  | "ingested"
  | "replied"
  | "updated"
  | "closed"
  | "reopened"
  | "commented"
  | "ignored"

const TEXT_MAX = TRUSTED_TEXT_MAX

const fullText = (issue: ForgeIssue) => `${issue.title}\n\n${issue.body}`.trim()
const reportText = (issue: ForgeIssue) => fullText(issue).slice(0, TEXT_MAX)
/** Only a text that is stored whole can be vouched for. */
const fits = (issue: ForgeIssue) => fullText(issue).length <= TEXT_MAX

/** The GitHub App's own account, whose writing is never a report. */
async function isOwnLogin(db: Db, login: string): Promise<boolean> {
  const app = await db.githubApp.findUnique({ where: { id: "install" } })
  return login.toLowerCase() === `${app?.slug}[bot]`.toLowerCase()
}

/**
 * A signed "opened" delivery from GitHub whose sender is the issue's author:
 * the only thing that shows who wrote a text.
 */
function writtenByAuthor(
  repo: InletRepo,
  action: InletAction,
  issue: ForgeIssue,
  delivery: ForgeDeliveryFacts | undefined,
): boolean {
  return (
    repo.connection.provider === "github" &&
    action === "opened" &&
    delivery !== undefined &&
    !delivery.transferred &&
    issue.authorId !== undefined &&
    delivery.senderId === issue.authorId
  )
}

const changesText = (delivery: ForgeDeliveryFacts) =>
  delivery.previousTitle !== undefined || delivery.previousBody !== undefined

/** A signed edit of the title or body by anybody but the author. */
function editedByOther(
  action: InletAction,
  issue: ForgeIssue,
  delivery: ForgeDeliveryFacts | undefined,
): boolean {
  return (
    action === "edited" &&
    delivery !== undefined &&
    changesText(delivery) &&
    (delivery.senderId === undefined || delivery.senderId !== issue.authorId)
  )
}

/**
 * Keeps a stored report's vouched text right. An edit is taken over only when
 * the author signed it and it started from the vouched text: anything else
 * ends it for good. A poll says nothing; its changed text no longer matches.
 */
function vouching(
  repo: InletRepo,
  action: InletAction,
  issue: ForgeIssue,
  delivery: ForgeDeliveryFacts | undefined,
  report: Report & { metadata: unknown },
  now: Date,
): Prisma.ReportUpdateInput {
  if (!delivery) return {}
  const text = reportText(issue).replaceAll("\u0000", "")
  if (writtenByAuthor(repo, action, issue, delivery)) {
    const imported = (report.metadata as { imported?: boolean } | null)
      ?.imported
    // A poll that was quicker than the delivery stored it without these. A
    // text that differs was changed since, by somebody this cannot name.
    return !imported &&
      !report.editedByOtherAt &&
      report.channel === "forge" &&
      report.kind === "report" &&
      report.text === text &&
      (!report.authorId || report.authorId === issue.authorId)
      ? {
          authorId: issue.authorId,
          authorLogin: issue.author,
          authorAssociation: issue.authorAssociation ?? null,
          postedVia: issue.viaApp ? `app:${issue.viaApp}` : null,
          vouchedHash: fits(issue) ? textHash(text) : null,
          openedAt: issue.createdAt,
        }
      : {}
  }
  const ended = { vouchedHash: null, editedByOtherAt: now }
  if (editedByOther(action, issue, delivery)) return ended
  if (action !== "edited" || !changesText(delivery) || !report.vouchedHash) {
    return {}
  }
  const before = reportText({
    ...issue,
    title: delivery.previousTitle ?? issue.title,
    body: delivery.previousBody ?? issue.body,
  })
  // It started from a text nobody signed for: an edit in between is unknown.
  if (textHash(before) !== report.vouchedHash) return ended
  return { vouchedHash: fits(issue) ? textHash(text) : null }
}

/**
 * The author said something after opening the issue. Comments are never
 * trusted, so a person has to read it before anything merges.
 */
async function markReply(
  db: Db,
  repoId: string,
  number: number,
  authorId: string | undefined,
  now: Date,
): Promise<void> {
  if (!authorId) return
  await db.report.updateMany({
    where: {
      repoId,
      forgeRef: `issue:${number}`,
      authorId,
      repliedAt: null,
    },
    data: { repliedAt: now },
  })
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
          ...forgeStateLines.closed,
          ...forgeStateLines.closedByKaido,
          ...forgeStateLines.reopened,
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
  name: (typeof forgeNames)[ForgeProvider],
  now: Date,
): Promise<boolean> {
  // A running fix closes the issue itself when its pull request lands. One that
  // waits for a person to merge it does not: they may have closed this.
  const run = await liveRun(db, issueId)
  const { count } = await db.issue.updateMany({
    where: {
      id: issueId,
      status: {
        notIn:
          run?.state === "pr_for_human"
            ? ["closed"]
            : ["closed", "fix_running"],
      },
    },
    data: {
      status: "closed",
      closeReason: "fixed",
      closedAt: now,
      heldAt: null,
      heldById: null,
      heldByName: null,
    },
  })
  if (count === 0) return false
  await db.activityEntry.create({
    data: {
      issueId,
      type: "status",
      body: forgeActivity.closed(name),
      createdAt: now,
    },
  })
  await notifyWatchers(db, {
    issueId,
    kind: "closed",
    body: `This was closed on ${name}.`,
  })
  return true
}

async function reopenFromForge(
  db: Db,
  issueId: string,
  name: (typeof forgeNames)[ForgeProvider],
  now: Date,
): Promise<boolean> {
  const issue = await db.issue.findUnique({ where: { id: issueId } })
  if (!issue) return false
  // As in `reopenIssue`: back to whoever had it.
  const live = issue.fixerSince ? await liveRun(db, issueId) : null
  const count = await db.$transaction(async (tx) => {
    const { count } = await tx.issue.updateMany({
      where: { id: issueId, status: "closed" },
      data: {
        status: live
          ? "fix_running"
          : issue.appRouting
            ? "new"
            : issue.appUndecided
              ? "waiting_review"
              : "open",
        closeReason: null,
        closedAt: null,
        openedAt: now,
      },
    })
    if (count > 0) await endApproval(tx, issueId)
    return count
  })
  if (count === 0) return false
  await db.activityEntry.create({
    data: {
      issueId,
      type: "status",
      body: forgeActivity.reopened(name),
      createdAt: now,
    },
  })
  if (issue.fixerSince && !live && !issue.mainBranch) {
    await askToTryAgain(db, issueId, await lastFix(db, issueId), now, true)
  }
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
  name: (typeof forgeNames)[ForgeProvider],
  now: Date,
): Promise<InletResult> {
  const close = async () =>
    (await closeFromForge(db, issueId, name, now)) ? "closed" : "ignored"
  const reopen = async () =>
    (await reopenFromForge(db, issueId, name, now)) ? "reopened" : "ignored"
  if (action === "closed") return close()
  if (action === "reopened") return reopen()
  if (action !== "polled") return "ignored"

  const last = await lastForgeState(db, issueId)
  const wasClosed =
    last !== null && !forgeStateLines.reopened.includes(last.body)
  if (issue.state === "closed" && !wasClosed) return close()
  if (issue.state === "open" && wasClosed) return reopen()
  return "ignored"
}

/**
 * The app that holds a shared repository's issue until one is chosen: one that
 * has not blocked its author.
 */
async function holder(db: Db, apps: App[], login: string): Promise<App> {
  const blocked = await blockedIn(
    db,
    apps.map((app) => app.id),
    login,
  )
  return apps.find((app) => !blocked.includes(app.id)) ?? apps[0]!
}

/** Which of these apps blocked who writes under this name on the forge. */
async function blockedIn(
  db: Db,
  appIds: string[],
  login: string,
): Promise<string[]> {
  const rows = await db.reporter.findMany({
    where: {
      appId: { in: appIds },
      externalId: `forge:${login}`,
      blockedAt: { not: null },
    },
    select: { appId: true },
  })
  return rows.map(({ appId }) => appId)
}

export async function handleForgeIssue(
  db: Db,
  repo: InletRepo,
  action: InletAction,
  issue: ForgeIssue,
  now: Date = new Date(),
  options: { imported?: boolean; delivery?: ForgeDeliveryFacts } = {},
): Promise<InletResult> {
  const name = forgeNames[repo.connection.provider]
  return withLock(`inlet:${repo.id}:${issue.number}`, async () => {
    const linked = await findLinked(db, repo.id, issue.number)

    if (linked.issue) {
      // A forge issue merged in as a duplicate only adds its report: closing
      // it must not close the issue it was merged into.
      const changed = linked.copy
        ? await followState(db, linked.copy.id, action, issue, name, now)
        : "ignored"
      const { source } = linked
      if (!source) return changed
      const text = reportText(issue)
      const edited = !isKaidos(issue.body) && source.text !== text
      // Closed by somebody other than Kaido, which closes its own issue
      // first: nothing merges unattended after that, as after a reply.
      const closed =
        issue.state === "closed" &&
        linked.issue.status !== "closed" &&
        !source.repliedAt
      const data: Prisma.ReportUpdateInput = {
        ...(edited ? { text, needsEmbedding: true } : {}),
        ...(closed ? { repliedAt: now } : {}),
        ...vouching(repo, action, issue, options.delivery, source, now),
      }
      if (Object.keys(data).length > 0) {
        await db.report.update({ where: { id: source.id }, data })
      }
      return edited && changed === "ignored" ? "updated" : changed
    }

    if (action === "closed" || issue.state !== "open") return "ignored"
    if (!repo.pullIssues) return "ignored"
    if (isKaidos(issue.body)) return "ignored"
    if (issue.isBot && !repo.pullBotIssues) return "ignored"
    if (await isOwnLogin(db, issue.author)) return "ignored"
    const apps = await appsUsing(db, repo.id)
    if (apps.length === 0) return "ignored"
    const routing = apps.length > 1
    const app = routing ? await holder(db, apps, issue.author) : apps[0]!

    // What the first import brings, by the job or by a sync, is old news.
    const imported =
      options.imported || (action === "polled" && !repo.importedAt)
    const result = await ingestReport(db, {
      appId: app.id,
      appRouting: routing,
      metadata: imported ? { imported: true } : undefined,
      channel: "forge",
      text: reportText(issue),
      reporter: { forgeLogin: issue.author },
      author: {
        id: issue.authorId,
        login: issue.author,
        association: issue.authorAssociation,
        viaApp: issue.viaApp,
        vouched:
          !imported &&
          fits(issue) &&
          writtenByAuthor(repo, action, issue, options.delivery),
        openedAt: issue.createdAt,
        editedByOther: editedByOther(action, issue, options.delivery),
      },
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
      if (routing) await queueRouting(db, result.issue.id)
    }
    return "ingested"
  })
}

/** Whether an issue of the repository is stored in any way. */
export async function knowsForgeIssue(
  db: Db,
  repoId: string,
  number: number,
): Promise<boolean> {
  const { source, copy } = await findLinked(db, repoId, number)
  return Boolean(source ?? copy)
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

/** Whether the last run for a trusted request found nothing to fix. */
async function foundNothing(db: Db, issueId: string): Promise<boolean> {
  const run = await db.fixRun.findFirst({
    where: { issueId, reproduceOnly: false },
    orderBy: [{ createdAt: "desc" }, { number: "desc" }],
  })
  return Boolean(run?.trustedPerson && foundBy(run))
}

/** The GitHub App that Claude Code's cloud sessions post through. */
const SESSION_APP = "claude"
const SESSION_LINK = /claude\.ai\/code\/(?:session|cse)_(\w+)/g

/**
 * Whether the session was at work when the forge stored the comment, for one
 * that arrives after its run moved on: it had begun, and the next thing the run
 * noted is that its turn ended with a push or without. Not known: no.
 */
function writtenAtWork(
  run: Pick<FixRun, "startedAt" | "timeline">,
  { createdAt }: ForgeComment,
): boolean {
  if (!run.startedAt || createdAt < run.startedAt) return false
  const entries = timelineOf(run)
  const next = entries.find(({ at }) => new Date(at) > createdAt)?.at
  // One pass can note several things at once.
  return entries.some(
    ({ at, event }) =>
      at === next && (event === PUSHED || event === RESUME.noCommits),
  )
}

/**
 * The fix run of this issue whose session posted a comment, or null: through
 * that app, under a trusted requester's account, while a session works on this
 * very issue, and with a link to no other session.
 */
async function postedBySession(
  db: Db,
  issue: Issue,
  comment: ForgeComment,
): Promise<string | null> {
  if (comment.viaApp !== SESSION_APP) return null
  const run = await db.fixRun.findFirst({
    where: {
      issueId: issue.id,
      sessionId: { not: null },
    },
    orderBy: { number: "desc" },
    select: {
      id: true,
      sessionId: true,
      state: true,
      startedAt: true,
      timeline: true,
    },
  })
  if (!run) return null
  const atWork = run.state === "starting" || LISTENING.includes(run.state)
  if (!atWork && !writtenAtWork(run, comment)) return null
  const own = run.sessionId?.replace(/^(?:session|cse)_/, "")
  const linked = [...comment.body.matchAll(SESSION_LINK)]
  return linked.every(([, id]) => id === own) ? run.id : null
}

/**
 * What a person wrote on the forge, as a comment on the issue or the pull
 * request. It is information: triage and the fixer get it quoted. Only a
 * trusted requester's counts as the team's, for the account that signed for the
 * delivery wrote it; what an app posted under their name does not. What the
 * issue's own fix session posted is kept with its run. Somebody the app has
 * blocked says nothing here either. It starts nothing.
 */
async function addComment(
  db: Db,
  repo: InletRepo,
  to: { issue: Issue } | { number: number },
  comment: ForgeComment,
  now: Date,
): Promise<InletResult> {
  const forgeRef = `${repo.id}:comment:${comment.id}`
  const body = comment.body.replaceAll("\u0000", "").trim().slice(0, TEXT_MAX)
  const issue = "issue" in to ? to.issue : null
  const apps = issue
    ? [issue.appId]
    : (await appsUsing(db, repo.id)).map((app) => app.id)
  if ((await blockedIn(db, apps, comment.author)).length > 0) return "ignored"
  const [entry] =
    issue && comment.authorId && repo.connection.provider === "github"
      ? await listedEntries(db, issue, { githubIds: [comment.authorId] })
      : []
  const fixRunId =
    issue && entry ? await postedBySession(db, issue, comment) : null
  const { count } = await db.message.createMany({
    skipDuplicates: true,
    data: {
      orgId: repo.orgId,
      issueId: issue?.id ?? null,
      fixRunId,
      ...("number" in to ? { repoId: repo.id, prNumber: to.number } : {}),
      from: "forge",
      authorName: comment.author,
      body,
      comment: true,
      forgeRef,
      createdAt: now,
    },
  })
  if (count === 0) return "ignored"
  if (issue && entry && !comment.viaApp) {
    const { id } = await db.message.findUniqueOrThrow({
      where: { forgeRef },
      select: { id: true },
    })
    await addFixerComment(db, {
      issueId: issue.id,
      body: body.slice(0, COMMENTS_MAX),
      by: { userId: null, name: entry.login ?? comment.author },
      now,
      messageId: id,
      saveOnly: true,
    })
  }
  return "commented"
}

/** A comment on a pull request: on its issue, where one is open for it. */
export async function handlePullComment(
  db: Db,
  repo: InletRepo,
  number: number,
  comment: ForgeComment,
  now: Date = new Date(),
): Promise<InletResult> {
  if (isKaidos(comment.body) || !comment.body.trim()) return "ignored"
  if (comment.isBot || (await isOwnLogin(db, comment.author))) return "ignored"
  const issueId = await issueOfPull(db, { repoId: repo.id, number })
  const issue =
    issueId && (await db.issue.findUnique({ where: { id: issueId } }))
  return addComment(db, repo, issue ? { issue } : { number }, comment, now)
}

/** An app wrote it under a person's name. A bot's own comments are the bot's. */
const isByApp = (comment: ForgeComment) =>
  Boolean(comment.viaApp) && !comment.isBot

/**
 * A comment by the reporter on an issue Kaido asked about is their reply; so is
 * one that comes while its app is being chosen, or after a run found nothing to
 * fix in a trusted request: the reviewer has to read what they say to that. What
 * an app posted under their name is no word of theirs, only information.
 */
export async function handleForgeComment(
  db: Db,
  repo: InletRepo,
  number: number,
  comment: ForgeComment,
  now: Date = new Date(),
): Promise<InletResult> {
  return withLock(`inlet:${repo.id}:${number}`, async () => {
    // Before anything can drop the comment: a quoted reply carries Kaido's
    // marker too. Kaido itself never writes as the account that asked.
    if (!isByApp(comment)) {
      await markReply(db, repo.id, number, comment.authorId, now)
    }
    if (isKaidos(comment.body) || !comment.body.trim()) return "ignored"
    if (comment.isBot && !repo.pullBotIssues) return "ignored"
    if (await isOwnLogin(db, comment.author)) return "ignored"

    const { issue } = await findLinked(db, repo.id, number)
    if (!issue || issue.status === "closed") return "ignored"
    if (
      isByApp(comment) ||
      (issue.status !== "waiting_reporter" &&
        !issue.appRouting &&
        !(await foundNothing(db, issue.id)))
    ) {
      return addComment(db, repo, { issue }, comment, now)
    }
    const theirs = await db.report.findFirst({
      where: {
        issueId: issue.id,
        channel: "forge",
        reporter: { forgeLogin: comment.author },
      },
    })
    if (!theirs) return addComment(db, repo, { issue }, comment, now)
    const ref = `comment:${comment.id}`
    const seen = await db.report.findUnique({
      where: { repoId_forgeRef: { repoId: repo.id, forgeRef: ref } },
    })
    if (seen) return "ignored"

    const result = await ingestReport(db, {
      // Where the issue went, not where a new one would go.
      appId: issue.appId,
      channel: "forge",
      text: comment.body.slice(0, TEXT_MAX),
      reporter: { forgeLogin: comment.author },
      // A comment is never trusted; this only says who wrote it.
      author: {
        id: comment.authorId,
        login: comment.author,
        association: comment.authorAssociation,
        viaApp: comment.viaApp,
        vouched: false,
      },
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
