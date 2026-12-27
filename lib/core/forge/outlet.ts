import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { absolute, paths } from "@/lib/core/urls"
import { usedBy } from "@/lib/core/repos/links"
import type { Db } from "@/lib/db"
import {
  forgeActivity,
  forgeErrors,
  forgeIssueCopy,
  forgeNames,
} from "@/lib/strings/forge"

import { forgeFor } from "./adapters"
import { withLock } from "./lock"

/** Kaido's issues and comments going out to the forge. */

/**
 * Text that was written from reports, made safe to publish: no addresses, and
 * no @mentions that would ping strangers.
 */
export const publishable = (text: string) =>
  text
    .replace(/[^\s<>()@]+@[^\s<>()@]+\.[^\s<>()@]+/g, "[email]")
    .replace(/@(?=\w)/g, "@\u200b")

/**
 * Creates the issue on the forge, once. Which repository: the one a fix was
 * chosen for, else the app's first. `url` is null when the app has none.
 * Nothing goes out while the issue's app is not chosen, and a confidential one
 * never does.
 */
export async function syncIssueToForge(
  db: Db,
  issueId: string,
): Promise<Result<{ url: string | null }>> {
  return withLock(`outlet:${issueId}`, async () => {
    const issue = await db.issue.findUnique({
      where: { id: issueId },
      include: {
        verdicts: {
          where: { repoId: { not: null } },
          orderBy: { createdAt: "desc" },
          take: 1,
        },
        reports: {
          where: { channel: "forge", kind: "report" },
          select: { repoId: true, forgeRef: true },
        },
      },
    })
    if (!issue) return fail("NOT_FOUND", forgeErrors.noIssue)
    if (issue.confidential) return fail("CONFLICT", forgeErrors.confidential)
    if (issue.forgeUrl) return ok({ url: issue.forgeUrl })
    if (issue.appUndecided) return fail("CONFLICT", forgeErrors.chooseApp)
    const used = await db.repo.findMany({
      where: usedBy(issue.appId),
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true },
    })
    const fixedIn = issue.verdicts[0]?.repoId
    const repoId = used.find((repo) => repo.id === fixedIn)?.id ?? used[0]?.id
    if (!repoId) return ok({ url: null })
    const found = await forgeFor(db, repoId)
    if (!found.ok) return found

    const alsoIn = issue.reports
      .filter((report) => report.repoId === repoId)
      .map((report) => /^issue:(\d+)$/.exec(report.forgeRef ?? "")?.[1])
      .filter((n) => n !== undefined)
      .map(Number)
    // Only what Kaido wrote goes out: never a report's text or address.
    const body = [
      issue.publicSummary ? publishable(issue.publicSummary) : null,
      forgeIssueCopy.reports(issue.reportCount),
      alsoIn.length ? forgeIssueCopy.alsoIn(alsoIn) : null,
      forgeIssueCopy.link(absolute(paths.issue(issue.number))),
    ]
      .filter(Boolean)
      .join("\n\n")
    const created = await found.forge.createIssue(found.repo, {
      title: issue.title
        ? publishable(issue.title)
        : forgeIssueCopy.title(issue.number),
      body,
    })
    if (!created.ok) return created
    await db.issue.update({
      where: { id: issue.id },
      data: {
        forgeRepoId: repoId,
        forgeNumber: created.issue.number,
        forgeUrl: created.issue.url,
      },
    })
    const { provider } = await db.forgeConnection.findFirstOrThrow({
      where: { repos: { some: { id: repoId } } },
      select: { provider: true },
    })
    await db.activityEntry.create({
      data: {
        issueId,
        type: "status",
        body: forgeActivity.pushed(forgeNames[provider]),
      },
    })
    return ok({ url: created.issue.url })
  })
}

/**
 * Tells a watcher on the forge: a comment on the issue they opened, else on
 * the Kaido issue's own copy.
 */
export async function commentForWatcher(
  db: Db,
  input: { issueId: string; reporterId: string; body: string },
): Promise<Result<{ commentId: string }>> {
  const issue = await db.issue.findUnique({
    where: { id: input.issueId },
    include: {
      reports: {
        where: { reporterId: input.reporterId, channel: "forge" },
        orderBy: { createdAt: "asc" },
      },
    },
  })
  if (!issue) return fail("NOT_FOUND", forgeErrors.noIssue)
  if (issue.confidential) return fail("CONFLICT", forgeErrors.confidential)
  const own = issue.reports.find((r) => r.forgeRef?.startsWith("issue:"))
  const repoId = own?.repoId ?? issue.forgeRepoId
  const number = own?.forgeRef
    ? Number(own.forgeRef.slice("issue:".length))
    : issue.forgeNumber
  if (!repoId || !number) return fail("NOT_FOUND", forgeErrors.noRepo)
  const found = await forgeFor(db, repoId)
  if (!found.ok) return found
  return found.forge.commentOnIssue(found.repo, number, input.body)
}
