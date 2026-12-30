import type { Db, DbTx } from "@/lib/db"
import type { Prisma } from "@/lib/generated/prisma/client"
import { trustActivity } from "@/lib/strings/trust"

import { originOf } from "./copies"
import { textHash, TRUSTED_TEXT_MAX } from "./text"

/**
 * Who a report may be trusted as. Code decides this from stored facts and the
 * list as it is now; nothing in a report's text or login counts, and an address
 * only once its owner used the link Kaido mailed for that report.
 */

export type Requester = {
  reportId: string
  reporterId: string
  /** The text as it was checked. A run is built from this and nothing else. */
  text: string
  /** The author has commented since: a person reads that first. */
  replied: boolean
  /** The repository the issue was opened in; null for any other. */
  repoId: string | null
  /**
   * Who asked: "github:<id>", "email:<address>", "admin:<id>" or
   * "api:<reporter's row>".
   */
  person: string
  /** The list entry; null for an admin or an app's account: they need none. */
  entryId: string | null
  /** For the audit trail and the screens. The model reads it: no address. */
  name: string
  label: string
}

type IssueKey = { id: string; orgId: string; appId: string }

/** What intake names a reporter known only by this address. */
const EMAIL_ID = "email:"

/** The address behind such a name. */
export const addressOf = (externalId: string) =>
  externalId.startsWith(EMAIL_ID) ? externalId.slice(EMAIL_ID.length) : null

/** The entries that count for these people in an app, the app's own first. */
export async function listedEntries(
  db: DbTx,
  { orgId, appId }: { orgId: string; appId: string },
  { githubIds = [], emails = [] }: { githubIds?: string[]; emails?: string[] },
) {
  if (githubIds.length === 0 && emails.length === 0) return []
  const rows = await db.trustedRequester.findMany({
    where: {
      orgId,
      confirmedAt: { not: null },
      removedAt: null,
      AND: [
        { OR: [{ githubId: { in: githubIds } }, { email: { in: emails } }] },
        { OR: [{ appId: null }, { appId }] },
      ],
    },
    orderBy: { confirmedAt: "asc" },
  })
  return rows.sort((a, b) => Number(!a.appId) - Number(!b.appId))
}

/**
 * The copies whose first report its author added something to, where it still
 * is: that never reaches the issue with the copy, and a person reads it first.
 */
async function repliedOrigins(
  db: Db,
  reports: { id: string; forgeRef: string | null }[],
): Promise<Set<string>> {
  const copies = reports.flatMap(({ id, forgeRef }) => {
    const origin = originOf(forgeRef)
    return origin ? [{ id, origin }] : []
  })
  if (copies.length === 0) return new Set()
  const origins = await db.report.findMany({
    where: { id: { in: copies.map(({ origin }) => origin) } },
    include: {
      issue: {
        select: {
          reports: {
            where: { kind: "reply" },
            select: { reporterId: true, createdAt: true },
          },
        },
      },
    },
  })
  const replied = new Set(
    origins
      .filter(
        (first) =>
          first.repliedAt !== null ||
          first.issue?.reports.some(
            (row) =>
              row.reporterId === first.reporterId &&
              row.createdAt >= first.createdAt,
          ),
      )
      .map(({ id }) => id),
  )
  return new Set(
    copies.filter(({ origin }) => replied.has(origin)).map(({ id }) => id),
  )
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
      channel: { in: ["forge", "admin", "portal", "api"] },
      reporter: { blockedAt: null },
    },
    orderBy: { createdAt: "asc" },
    include: {
      reporter: { select: { externalId: true } },
      repo: {
        select: { orgId: true, connection: { select: { provider: true } } },
      },
    },
  })

  const repliedTo = await repliedOrigins(db, reports)
  const written = reports.filter(
    (report) =>
      report.channel === "forge" &&
      report.kind === "report" &&
      (report.forgeRef?.startsWith("issue:") || originOf(report.forgeRef)) &&
      report.repo?.orgId === issue.orgId &&
      report.repo.connection.provider === "github" &&
      report.authorId !== null &&
      report.editedByOtherAt === null &&
      report.openedAt !== null &&
      report.vouchedHash !== null &&
      report.vouchedHash === textHash(report.text),
  )
  // The click on the mailed link vouches for the text its page showed.
  const confirmed = new Map(
    reports.flatMap((report) => {
      const email = addressOf(report.reporter.externalId)
      return report.channel === "portal" &&
        report.kind === "report" &&
        report.confirmedAt !== null &&
        report.text.length <= TRUSTED_TEXT_MAX &&
        email
        ? [[report.id, email] as const]
        : []
    }),
  )
  const entries = await listedEntries(db, issue, {
    githubIds: written.map((report) => report.authorId!),
    emails: [...confirmed.values()],
  })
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
      reporterId: report.reporterId,
      repoId: report.repoId,
      text: report.text,
      replied: report.repliedAt !== null || repliedTo.has(report.id),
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
    const email = confirmed.get(report.id)
    if (!email && !written.includes(report)) return []
    // Being added does not reach back to what was opened before.
    const entry = entries.find(
      (row) =>
        (email ? row.email === email : row.githubId === report.authorId) &&
        row.confirmedAt! <=
          (report.channel === "forge" ? report.openedAt! : report.createdAt),
    )
    if (!entry) return []
    if (email) {
      return [
        {
          ...base,
          // As with a comment on the forge: a person reads what they added.
          replied:
            repliedTo.has(report.id) ||
            reports.some(
              (row) =>
                row.kind === "reply" &&
                row.reporterId === report.reporterId &&
                row.createdAt >= report.createdAt,
            ),
          person: `${EMAIL_ID}${email}`,
          entryId: entry.id,
          name: entry.label || trustActivity.byEmail,
          label: entry.label,
        },
      ]
    }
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

/**
 * The reporters whose words may send a trusted request on: those it is trusted
 * for, as nobody else may start or restart its fix. Null: anybody's do. It is
 * no trusted request, or the organization does not ask about others
 * (`Organization.askUntrusted`).
 */
export async function heardOn(
  db: Db,
  issue: IssueKey,
): Promise<string[] | null> {
  const org = await db.organization.findUniqueOrThrow({
    where: { id: issue.orgId },
    select: { askUntrusted: true },
  })
  if (!org.askUntrusted) return null
  const trusted = await trustedReports(db, issue)
  return trusted.length > 0 ? trusted.map((row) => row.reporterId) : null
}

/**
 * Comments from the forge that are somebody else's word. A trusted person's is
 * one of the team's (`activityId`), and what the issue's own fix session posted
 * says nothing new (`fixRunId`).
 */
export const OTHERS_COMMENTS = {
  from: "forge",
  activityId: null,
  fixRunId: null,
} satisfies Prisma.MessageWhereInput

/**
 * Nobody else has a word in this issue: no report, and no comment from the
 * forge (`OTHERS_COMMENTS`).
 */
export async function onlyTrustedWords(
  db: Db,
  issue: IssueKey,
): Promise<boolean> {
  const [trusted, all, comments] = await Promise.all([
    trustedReports(db, issue),
    db.report.count({ where: { issueId: issue.id } }),
    db.message.count({
      where: { issueId: issue.id, ...OTHERS_COMMENTS },
    }),
  ])
  return all > 0 && trusted.length === all && comments === 0
}
