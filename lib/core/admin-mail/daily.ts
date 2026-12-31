import { timeAgo } from "@kaperkunde/next-kit"

import { OF_LIVE_APP } from "@/lib/core/apps/live"
import type {
  MailMessage,
  MailRow,
  MailSection,
} from "@/lib/core/contracts/seams"
import { listOpenPulls } from "@/lib/core/pulls/list"
import { dueKey, isTimeZone } from "@/lib/core/review/schedule"
import { issuesIn } from "@/lib/core/state/read"
import { STATES, type StateName } from "@/lib/core/state/types"
import { paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import type { Prisma } from "@/lib/generated/prisma/client"
import { DAILY_MAIL } from "@/lib/strings/admin-mail"
import { REASON, STATE, stateTitle } from "@/lib/strings/state"

import { DAILY } from "./events"
import { mergedPulls } from "./find"
import {
  confidentialPulls,
  issueLine,
  linkIn,
  NAMED,
  pullLine,
  toolQuestions,
} from "./line"
import { dailyChoices } from "./settings"

/** The daily summary: one mail for each admin, about every organization. */

const DAY_MS = 24 * 60 * 60_000
/** After a longer silence it tells of the last week alone. */
const LONGEST_MS = 7 * DAY_MS
/** Of each list. What is left out is counted. */
const SHOWN = 10

/** Puts today's in the outbox of each admin whose time has come. */
export async function queueDaily(db: Db, now: Date): Promise<void> {
  const due = (await dailyChoices(db)).flatMap(
    ({ userId, on, time, timezone }) => {
      const day =
        on &&
        dueKey(
          {
            reviewFrequency: "daily",
            reviewTime: time,
            reviewWeekday: 0,
            reviewTimezone: timezone,
          },
          now,
        )
      return day ? [{ userId, key: `${DAILY}:${day}` }] : []
    },
  )
  await db.adminMail.createMany({
    data: due.map((row) => ({
      ...row,
      event: DAILY,
      createdAt: now,
      nextAttemptAt: now,
    })),
    skipDuplicates: true,
  })
}

/** Longest first in what waits, newest first in what happened. */
function list(
  title: string,
  rows: MailRow[],
  total: number,
  all: string,
): MailSection[] {
  if (total === 0) return []
  const shown = rows.slice(0, SHOWN)
  const left = total - shown.length
  const more = left > 0 ? [{ text: DAILY_MAIL.more(left), url: all }] : []
  return [{ title, rows: [...shown, ...more] }]
}

const facts = (...parts: (string | null | undefined)[]) =>
  parts.filter(Boolean).join(" · ") || undefined

type About = {
  needYou: number
  done: number
  added: number
  sections: MailSection[]
}

/** Null: nothing is open there, and nothing happened. */
async function aboutOrg(
  db: Db,
  orgId: string,
  /** Its link to a page. */
  link: (path: string) => string,
  since: Date,
  now: Date,
): Promise<About | null> {
  const during = (where: Prisma.IssueWhereInput): Prisma.IssueWhereInput => ({
    AND: [{ orgId }, OF_LIVE_APP, where],
  })
  const added = during({ createdAt: { gte: since } })
  const closed = { status: "closed", closedAt: { gte: since } } as const
  const done = during({
    ...closed,
    closeReason: { in: ["fixed", "recovered"] },
  })
  const other = during({
    ...closed,
    OR: [
      { closeReason: null },
      { closeReason: { notIn: ["fixed", "recovered"] } },
    ],
  })
  const failed = {
    orgId,
    state: "failed",
    finishedAt: { gte: since },
    issue: OF_LIVE_APP,
  } satisfies Prisma.FixRunWhereInput
  const issues = (
    where: Prisma.IssueWhereInput,
    newest: "createdAt" | "closedAt",
  ) =>
    db.issue.findMany({
      where,
      orderBy: [{ [newest]: "desc" }, { number: "desc" }],
      take: SHOWN,
      select: { id: true, closedAt: true, closeReason: true, ...NAMED },
    })
  const [open, pulls, kept, merged, newCount, doneCount, otherCount, failures] =
    await Promise.all([
      issuesIn(db, orgId, [...STATES], now),
      listOpenPulls(
        db,
        orgId,
        { needsYou: true, apart: true, hideMerged: true, limit: 1000 },
        now,
      ),
      confidentialPulls(db, [orgId]),
      mergedPulls(db, since, orgId),
      db.issue.count({ where: added }),
      db.issue.count({ where: done }),
      db.issue.count({ where: other }),
      db.fixRun.count({ where: failed }),
    ])
  if (
    open.size + pulls.needYou + merged.length + failures === 0 &&
    newCount + doneCount + otherCount === 0
  ) {
    return null
  }

  const needing = [...open].filter(([, { state }]) => state === "needs_you")
  const needYou = needing.length + pulls.needYou
  const waiting = [
    ...needing.map(([id, at]) => ({ id, pull: null, at })),
    ...pulls.items.map((pull) => ({ id: null, pull, at: pull.at })),
  ]
    .sort(
      (a, b) => (a.at.since ?? now).getTime() - (b.at.since ?? now).getTime(),
    )
    .slice(0, SHOWN)
  const [named, calls, newest, completed, otherwise, failedRuns] =
    await Promise.all([
      db.issue.findMany({
        where: { id: { in: waiting.flatMap(({ id }) => id ?? []) } },
        select: { id: true, ...NAMED },
      }),
      toolQuestions(db, new Map(needing)),
      issues(added, "createdAt"),
      issues(done, "closedAt"),
      issues(other, "closedAt"),
      db.fixRun.findMany({
        where: failed,
        orderBy: { finishedAt: "desc" },
        take: SHOWN,
        select: { id: true, finishedAt: true, issue: { select: NAMED } },
      }),
    ])
  const ago = (at: Date | null) => at && timeAgo(at, now)
  const issueRow = (
    issue: (typeof named)[number],
    ...detail: (string | null | undefined)[]
  ): MailRow => ({
    text: issueLine(issue),
    detail: facts(...detail),
    url: link(paths.issue(issue.number)),
  })
  const closedRow = (issue: (typeof completed)[number]) =>
    issueRow(
      issue,
      issue.closeReason && REASON[issue.closeReason](null),
      ago(issue.closedAt),
    )
  const byId = new Map(named.map((issue) => [issue.id, issue]))
  const states = new Map<StateName, number>()
  for (const { state } of open.values()) {
    states.set(state, (states.get(state) ?? 0) + 1)
  }
  const pages = {
    needYou: link(paths.overview()),
    done: link(paths.issuesAt("done")),
    issues: link(paths.issues()),
    runs: link(paths.fixRuns()),
  }
  return {
    needYou,
    done: doneCount,
    added: newCount,
    sections: [
      {
        figures: [
          { label: DAILY_MAIL.needYou, value: needYou, url: pages.needYou },
          { label: DAILY_MAIL.done, value: doneCount, url: pages.done },
          { label: DAILY_MAIL.added, value: newCount, url: pages.issues },
        ],
      },
      ...list(
        DAILY_MAIL.needYou,
        waiting.flatMap(({ id, pull, at }): MailRow[] => {
          const why =
            (id && calls.get(id)) ??
            REASON[at.reason](null) ??
            stateTitle(at.state, at.owner)
          const detail = [why, ago(at.since)]
          if (pull) {
            const path = paths.pull(pull.repoId, pull.number)
            const text =
              kept.get(path) ?? pullLine(pull.repo, pull.number, pull.title)
            return [{ text, detail: facts(...detail), url: link(path) }]
          }
          const issue = byId.get(id)
          return issue ? [issueRow(issue, ...detail)] : []
        }),
        needYou,
        pages.needYou,
      ),
      ...list(
        DAILY_MAIL.failed,
        failedRuns.map(({ id, finishedAt, issue }) => ({
          text: issueLine(issue),
          detail: facts(ago(finishedAt)),
          url: link(paths.fixRun(id)),
        })),
        failures,
        pages.runs,
      ),
      ...list(DAILY_MAIL.done, completed.map(closedRow), doneCount, pages.done),
      ...list(
        DAILY_MAIL.merged,
        merged
          .sort((a, b) => b.at.getTime() - a.at.getTime())
          .map(({ title, path, at }) => ({
            text: kept.get(path) ?? title,
            detail: facts(ago(at)),
            url: link(path),
          })),
        merged.length,
        pages.runs,
      ),
      ...list(
        DAILY_MAIL.added,
        newest.map((issue) =>
          issueRow(issue, STATE[open.get(issue.id)?.state ?? "done"]),
        ),
        newCount,
        pages.issues,
      ),
      ...list(
        DAILY_MAIL.otherwise,
        otherwise.map(closedRow),
        otherCount,
        pages.done,
      ),
      ...(open.size > 0
        ? [
            {
              title: `${DAILY_MAIL.open}: ${open.size}`,
              figures: STATES.flatMap((state) => {
                const value = states.get(state)
                const url = link(paths.issuesAt(state))
                return value ? [{ label: STATE[state], value, url }] : []
              }),
            },
          ]
        : []),
    ],
  }
}

/** What an admin's summary says now. Null: there is nothing to say. */
export async function dailySummary(
  db: Db,
  userId: string,
  now: Date,
): Promise<Pick<
  MailMessage,
  "subject" | "preheader" | "paragraphs" | "sections"
> | null> {
  const [orgs, last, [choice]] = await Promise.all([
    db.organization.findMany({
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, name: true, slug: true },
    }),
    db.adminMail.findFirst({
      where: { userId, event: DAILY, status: "sent" },
      orderBy: { sentAt: "desc" },
      select: { sentAt: true },
    }),
    dailyChoices(db, userId),
  ])
  const longest = new Date(now.getTime() - LONGEST_MS)
  const since =
    last?.sentAt && last.sentAt > longest
      ? last.sentAt
      : new Date(now.getTime() - DAY_MS)
  const several = orgs.length > 1
  const sections: MailSection[] = []
  const total = { needYou: 0, done: 0, added: 0 }
  for (const { id, name, slug } of orgs) {
    const link = (path: string) => linkIn(several ? slug : null, path)
    const about = await aboutOrg(db, id, link, since, now)
    if (!about) continue
    if (several) sections.push({ heading: name })
    sections.push(...about.sections)
    total.needYou += about.needYou
    total.done += about.done
    total.added += about.added
  }
  if (sections.length === 0) return null
  const zone = choice?.timezone ?? "UTC"
  const rows = sections.flatMap((one) => ("rows" in one ? one.rows : []))
  return {
    subject: DAILY_MAIL.subject(total.needYou, total.done, total.added),
    // What is on top, as far as an inbox shows it.
    preheader:
      rows
        .slice(0, 3)
        .map(({ text }) => text)
        .join(" · ") || undefined,
    paragraphs: [DAILY_MAIL.since(since, isTimeZone(zone) ? zone : "UTC")],
    sections,
  }
}
