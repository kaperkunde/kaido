import type { Db, DbTx } from "@/lib/db"

import { textHash } from "./text"

/**
 * Who a report may be trusted as. Code decides this from stored facts and the
 * list as it is now; nothing in a report's text, login or address counts.
 */

/** An admin's own requests are capped like anybody's. */
export const ADMIN_DAILY_CAP = 5

export type Requester = {
  reportId: string
  /** The text as it was checked. A run is built from this and nothing else. */
  text: string
  /** The author has commented since: a person reads that first. */
  replied: boolean
  /** The repository the issue was opened in; null for an admin's request. */
  repoId: string | null
  /** Who it counts against: "github:<id>" or "admin:<id>". */
  person: string
  /** The list entry; null for an admin, who needs none. */
  entryId: string | null
  /** For the audit trail and the screens. */
  name: string
  label: string
  dailyCap: number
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
      channel: { in: ["forge", "admin"] },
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
              dailyCap: ADMIN_DAILY_CAP,
            },
          ]
    }
    if (!written.includes(report)) return []
    // Being added does not reach back to what was opened before.
    const entry = entries.find(
      (row) =>
        row.githubId === report.authorId &&
        row.confirmedAt! <=
          (report.channel === "forge" ? report.openedAt! : report.createdAt),
    )
    if (!entry) return []
    return [
      {
        ...base,
        person: `github:${entry.githubId}`,
        entryId: entry.id,
        name: `@${entry.login}`,
        label: entry.label,
        dailyCap: entry.dailyCap,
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

const DAY_MS = 24 * 60 * 60 * 1000

/** How many trusted runs this person had in the last 24 hours. */
export function runsToday(
  db: DbTx,
  orgId: string,
  person: string,
  now: Date,
): Promise<number> {
  return db.fixRun.count({
    where: {
      orgId,
      trustedPerson: person,
      createdAt: { gt: new Date(now.getTime() - DAY_MS) },
    },
  })
}
