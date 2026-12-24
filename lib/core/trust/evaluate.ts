import type { Db, DbTx } from "@/lib/db"
import { trustActivity } from "@/lib/strings/trust"

import { textHash } from "./text"

/**
 * Who a report may be trusted as. Code decides this from stored facts and the
 * list as it is now; nothing in a report's text, login or address counts.
 */

export type Requester = {
  reportId: string
  /** The text as it was checked. A run is built from this and nothing else. */
  text: string
  /** The author has commented since: a person reads that first. */
  replied: boolean
  /** The repository the issue was opened in; null for any other. */
  repoId: string | null
  /** Who asked: "github:<id>", "admin:<id>" or "api:<reporter's row>". */
  person: string
  /** The list entry; null for an admin or an app's account: they need none. */
  entryId: string | null
  /** For the audit trail and the screens. */
  name: string
  label: string
}

type IssueKey = { id: string; orgId: string; appId: string }

/** The entries that count for an account in an app, the app's own first. */
export async function listedEntries(
  db: DbTx,
  { orgId, appId }: { orgId: string; appId: string },
  githubIds: string[],
) {
  if (githubIds.length === 0) return []
  const rows = await db.trustedRequester.findMany({
    where: {
      orgId,
      githubId: { in: githubIds },
      confirmedAt: { not: null },
      removedAt: null,
      OR: [{ appId: null }, { appId }],
    },
    orderBy: { confirmedAt: "asc" },
  })
  return rows.sort((a, b) => Number(!a.appId) - Number(!b.appId))
}

/** The issue's trusted reports, oldest first. */
export async function trustedReports(
  db: Db,
  issue: IssueKey,
): Promise<Requester[]> {
  const reports = await db.report.findMany({
    where: {
      issueId: issue.id,
      pendingEmail: false,
      channel: { in: ["forge", "admin", "api"] },
      reporter: { blockedAt: null },
    },
    orderBy: { createdAt: "asc" },
    include: {
      repo: {
        select: { orgId: true, connection: { select: { provider: true } } },
      },
    },
  })

  const written = reports.filter(
    (report) =>
      report.channel === "forge" &&
      report.kind === "report" &&
      report.forgeRef?.startsWith("issue:") &&
      report.repo?.orgId === issue.orgId &&
      report.repo.connection.provider === "github" &&
      report.authorId !== null &&
      report.editedByOtherAt === null &&
      report.openedAt !== null &&
      report.vouchedHash !== null &&
      report.vouchedHash === textHash(report.text),
  )
  const entries = await listedEntries(
    db,
    issue,
    written.map((report) => report.authorId!),
  )
  // An app speaks for its own accounts only, while its key may.
  const keys = await db.apiKey.findMany({
    where: {
      id: { in: reports.flatMap((report) => report.vouchedKeyId ?? []) },
      appId: issue.appId,
      revokedAt: null,
      trustedAt: { not: null },
    },
  })
  const admins = new Map(
    (
      await db.user.findMany({
        where: {
          id: {
            in: reports.flatMap((report) =>
              report.channel === "admin" && report.adminId
                ? [report.adminId]
                : [],
            ),
          },
        },
        select: { id: true, name: true },
      })
    ).map((user) => [user.id, user.name]),
  )

  return reports.flatMap((report): Requester[] => {
    const base = {
      reportId: report.id,
      repoId: report.repoId,
      text: report.text,
      replied: report.repliedAt !== null,
    }
    if (report.channel === "admin") {
      const name = report.adminId ? admins.get(report.adminId) : undefined
      return name === undefined
        ? []
        : [
            {
              ...base,
              repoId: null,
              person: `admin:${report.adminId}`,
              entryId: null,
              name,
              label: "admin",
            },
          ]
    }
    if (report.channel === "api") {
      const key = keys.find(
        (row) =>
          row.id === report.vouchedKeyId && row.trustedAt! <= report.createdAt,
      )
      return key &&
        report.kind === "report" &&
        report.vouchedHash === textHash(report.text)
        ? [
            {
              ...base,
              person: `api:${report.reporterId}`,
              entryId: null,
              name: trustActivity.appAccount(key.label),
              label: "app account",
            },
          ]
        : []
    }
    if (!written.includes(report)) return []
    // Being added does not reach back to what was opened before.
    const entry = entries.find(
      (row) =>
        row.githubId === report.authorId &&
        row.confirmedAt! <= report.openedAt!,
    )
    if (!entry) return []
    return [
      {
        ...base,
        person: `github:${entry.githubId}`,
        entryId: entry.id,
        name: `@${entry.login}`,
        label: entry.label,
      },
    ]
  })
}

/** Nobody else has a word in this issue. */
export async function onlyTrustedReports(
  db: Db,
  issue: IssueKey,
): Promise<boolean> {
  const [trusted, all] = await Promise.all([
    trustedReports(db, issue),
    db.report.count({ where: { issueId: issue.id } }),
  ])
  return all > 0 && trusted.length === all
}
