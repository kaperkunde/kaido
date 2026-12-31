import { OF_LIVE_APP } from "@/lib/core/apps/live"
import type { Delivery } from "@/lib/core/contracts/verdict"
import { reviewProgress, type ReviewProgress } from "@/lib/core/review/progress"
import { stateView } from "@/lib/core/state/issue"
import { issueStates } from "@/lib/core/state/read"
import type { State, StateName, StateView } from "@/lib/core/state/types"
import type { Db } from "@/lib/db"
import { Prisma } from "@/lib/generated/prisma/client"
import type {
  Channel,
  IssueStatus,
  ForgeProvider,
  IssueKind,
  Severity,
  VerdictKind,
} from "@/lib/generated/prisma/client"
import { appChoiceCopy } from "@/lib/strings/forge"

import {
  issueTitle,
  labelOfDecision,
  decisionLabel,
  pullHeldFor,
  readRecommended,
  shortRepo,
} from "./labels"
import { oldStatus, WITH_PERSON } from "./old-status"
import { waitingForYou } from "./waiting"

/** What the lists show of an issue. */

export const PAGE_SIZE = 25
export const CSV_MAX = 5000

export type IssueFilter = {
  state?: StateName
  status?: "open" | "all" | IssueStatus
  verdict?: "any" | "none" | VerdictKind
  channel?: "any" | Channel
  app?: string
  maybeDuplicate?: boolean
  severity?: Severity
  search?: string
}

export const rowInclude = {
  app: {
    select: {
      slug: true,
      name: true,
      archivedAt: true,
      alwaysReviewFixes: true,
    },
  },
  reports: {
    orderBy: { createdAt: "asc" },
    select: {
      text: true,
      channel: true,
      repo: { select: { connection: { select: { provider: true } } } },
    },
  },
  maybeDuplicateOf: { select: { number: true } },
  verdicts: {
    where: { state: { not: "replaced" } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 1,
    include: {
      repo: { select: { id: true, fullName: true } },
      duplicateOf: { select: { number: true } },
      waitsFor: { select: { number: true } },
      waitsForRepo: { select: { fullName: true } },
    },
  },
  _count: { select: { watchers: true } },
} satisfies Prisma.IssueInclude

type RawRow = Prisma.IssueGetPayload<{ include: typeof rowInclude }>

export type VerdictSummary = {
  kind: VerdictKind
  label: string
  /** For a suggestion that waits: what it suggests. */
  suggests: string | null
  /** fix: how it was picked to land. Null: the repository's strategy. */
  delivery: Delivery | null
  deliveryByRules: boolean
  state: string
  source: string
  reasoning: string
  at: string
}

export type IssueRow = {
  number: number
  title: string
  /** Empty while nobody has chosen the app. */
  app: string
  appName: string
  appUndecided: boolean
  /** It stays with the team: not on the forge, nor on the portal. */
  confidential: boolean
  /** Where its repository reports come from. */
  provider: ForgeProvider | null
  /** As before there was a state (`oldStatus`). */
  status: IssueStatus
  /** What it is at, whose move it is, and why. */
  state: StateView
  kind: IssueKind | null
  /** Bugs only. */
  severity: Severity | null
  /** A person set it: no review changes it. */
  kindByHand: boolean
  severityByHand: boolean
  closeReason: string | null
  maybeDuplicateOf: number | null
  reports: number
  watchers: number
  channels: Channel[]
  verdict: VerdictSummary | null
  /** New issues only: whether and when the AI issue reviewer looks at it. */
  review: ReviewProgress | null
  createdAt: string
  lastReportAt: string
}

export async function repoNames(
  db: Db,
  orgId: string,
): Promise<Map<string, string>> {
  const repos = await db.repo.findMany({
    where: { orgId },
    select: { id: true, fullName: true },
  })
  return new Map(repos.map((repo) => [repo.id, repo.fullName]))
}

export function verdictSummary(
  verdict: RawRow["verdicts"][number],
  repos: ReadonlyMap<string, string>,
): VerdictSummary {
  const recommended = readRecommended(verdict.recommended)
  return {
    kind: verdict.kind,
    label: decisionLabel({
      kind: verdict.kind,
      repo: verdict.repo ? shortRepo(verdict.repo.fullName) : null,
      duplicateOf: verdict.duplicateOf?.number,
      waitsFor: verdict.waitsFor?.number,
      waitsForPull: pullHeldFor(verdict),
      closeReason: verdict.closeReason,
    }),
    delivery:
      verdict.delivery === "branch_only" ? null : (verdict.delivery ?? null),
    deliveryByRules: verdict.deliveryByRules,
    suggests:
      verdict.state === "awaiting_review" && recommended
        ? labelOfDecision(recommended, repos)
        : null,
    state: verdict.state,
    source: verdict.source,
    reasoning: verdict.reasoning,
    at: verdict.createdAt.toISOString(),
  }
}

export function issueRow(
  row: RawRow,
  repos: ReadonlyMap<string, string>,
  /** From reviewProgress(). Null where no issue can be new. */
  progress: Awaited<ReturnType<typeof reviewProgress>> | null,
  /** From issueStates(). */
  state: State | undefined,
  /** From oldStatus(). */
  statusOf: Awaited<ReturnType<typeof oldStatus>>,
): IssueRow {
  const [verdict] = row.verdicts
  return {
    number: row.number,
    title: issueTitle(row.title, row.reports[0]?.text),
    app: row.appUndecided ? "" : row.app.slug,
    appName: !row.appUndecided
      ? row.app.name
      : row.appRouting
        ? appChoiceCopy.choosing
        : appChoiceCopy.undecided,
    appUndecided: row.appUndecided,
    confidential: row.confidential,
    provider:
      row.reports.find((report) => report.repo)?.repo?.connection.provider ??
      null,
    status: statusOf(row),
    state: stateView(state!),
    kind: row.kind,
    severity: row.severity,
    kindByHand: row.kindByHand,
    severityByHand: row.severityByHand,
    closeReason: row.closeReason,
    maybeDuplicateOf:
      row.status === "closed" ? null : (row.maybeDuplicateOf?.number ?? null),
    reports: row.reportCount,
    watchers: row._count.watchers,
    channels: [...new Set(row.reports.map((report) => report.channel))],
    verdict: verdict ? verdictSummary(verdict, repos) : null,
    review: progress?.(row) ?? null,
    createdAt: row.createdAt.toISOString(),
    lastReportAt: row.lastReportAt.toISOString(),
  }
}

/** Issues whose latest verdict is of this kind. */
async function latestVerdictIs(
  db: Db,
  orgId: string,
  kind: VerdictKind,
): Promise<string[]> {
  const rows = await db.$queryRaw<{ issueId: string }[]>`
    SELECT "issueId" FROM (
      SELECT DISTINCT ON (v."issueId") v."issueId", v."kind"::text AS "kind"
      FROM "Verdict" v JOIN "Issue" i ON i."id" = v."issueId"
      WHERE i."orgId" = ${orgId} AND v."state" <> 'replaced'
      ORDER BY v."issueId", v."createdAt" DESC, v."id" DESC
    ) latest
    WHERE "kind" = ${kind}`
  return rows.map((row) => row.issueId)
}

async function whereFor(
  db: Db,
  orgId: string,
  filter: IssueFilter,
  now: Date,
): Promise<Prisma.IssueWhereInput> {
  const and: Prisma.IssueWhereInput[] = [{ orgId }]
  // Every state but Done is one of an open issue.
  const status =
    filter.status ??
    (filter.state === "done" ? "closed" : filter.state ? "all" : "open")
  if (status === "open") and.push({ status: { not: "closed" } })
  else if (status !== "all") and.push({ status })
  // Those are given as open.
  if (status === "fix_running") and.push({ NOT: WITH_PERSON })
  if (filter.state) {
    const states = await issueStates(
      db,
      orgId,
      { status: filter.state === "done" ? "closed" : { not: "closed" } },
      now,
    )
    and.push({
      id: {
        in: [...states]
          .filter(([, { state }]) => state === filter.state)
          .map(([id]) => id),
      },
    })
  }
  if (filter.verdict === "none") and.push({ verdicts: { none: {} } })
  else if (filter.verdict && filter.verdict !== "any") {
    const latest = await latestVerdictIs(db, orgId, filter.verdict)
    // A person's hold lies over the verdict that it had.
    and.push(
      filter.verdict === "hold"
        ? { OR: [{ id: { in: latest } }, { heldAt: { not: null } }] }
        : { id: { in: latest } },
    )
  }
  if (filter.channel && filter.channel !== "any") {
    and.push({ reports: { some: { channel: filter.channel } } })
  }
  if (filter.app) {
    and.push({ app: { slug: filter.app }, appUndecided: false })
  } else if (status !== "all" && status !== "closed") {
    // An archived app's are found by naming it, or in the whole history.
    and.push(OF_LIVE_APP)
  }
  if (filter.severity) and.push({ severity: filter.severity })
  if (filter.maybeDuplicate) {
    and.push({ maybeDuplicateOfId: { not: null } })
  }
  const search = filter.search?.trim()
  if (search) {
    const number = /^#?(\d{1,9})$/.exec(search)?.[1]
    const contains = { contains: search, mode: "insensitive" as const }
    and.push({
      OR: [
        ...(number ? [{ number: Number(number) }] : []),
        { title: contains },
        { reports: { some: { text: contains } } },
      ],
    })
  }
  return { AND: and }
}

export async function listIssueRows(
  db: Db,
  orgId: string,
  filter: IssueFilter,
  {
    page = 1,
    size = PAGE_SIZE,
    now = new Date(),
  }: { page?: number; size?: number; now?: Date } = {},
) {
  const where = await whereFor(db, orgId, filter, now)
  const [rows, matching, total, open, waiting, repos, progress] =
    await Promise.all([
      db.issue.findMany({
        where,
        include: rowInclude,
        orderBy: { number: "desc" },
        skip: (page - 1) * size,
        take: size,
      }),
      db.issue.count({ where }),
      db.issue.count({ where: { orgId } }),
      db.issue.count({
        where: { ...OF_LIVE_APP, orgId, status: { not: "closed" } },
      }),
      waitingForYou(db, orgId, now),
      repoNames(db, orgId),
      reviewProgress(db, orgId, now),
    ])
  const ids = rows.map((row) => row.id)
  const states = await issueStates(db, orgId, { id: { in: ids } }, now)
  const statusOf = await oldStatus(db, ids)
  return {
    issues: rows.map((row) =>
      issueRow(row, repos, progress, states.get(row.id), statusOf),
    ),
    matching,
    total,
    open,
    waiting: waiting.length,
    page,
    pages: Math.max(1, Math.ceil(matching / size)),
  }
}

/** A cell a spreadsheet will not run as a formula. */
function cell(value: string | number | null): string {
  let text = value === null ? "" : String(value)
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export function toCsv(rows: IssueRow[]): string {
  const head = [
    "number",
    "title",
    "app",
    "status",
    "state",
    "reason",
    "kind",
    "severity",
    "close_reason",
    "reports",
    "watchers",
    "channels",
    "latest_verdict",
    "created_at",
    "last_report_at",
  ]
  return [
    head,
    ...rows.map((row) => [
      row.number,
      row.title,
      row.app,
      row.status,
      row.state.title,
      row.state.says,
      row.kind,
      row.severity,
      row.closeReason,
      row.reports,
      row.watchers,
      row.channels.join(" "),
      row.verdict?.label ?? null,
      row.createdAt,
      row.lastReportAt,
    ]),
  ]
    .map((line) => line.map(cell).join(","))
    .join("\r\n")
}
