import type { EmailParagraph } from "@kaperkunde/mail"

import { OF_LIVE_APP } from "@/lib/core/apps/live"
import { listOpenPulls } from "@/lib/core/pulls/list"
import { dueKey } from "@/lib/core/review/schedule"
import { issuesIn } from "@/lib/core/state/read"
import { STATES, type StateName } from "@/lib/core/state/types"
import { paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import type { Prisma } from "@/lib/generated/prisma/client"
import { DAILY_MAIL } from "@/lib/strings/admin-mail"
import { REASON } from "@/lib/strings/state"

import { DAILY } from "./events"
import { mergedPulls } from "./find"
import { confidentialPulls, issueLine, NAMED, pullLine } from "./line"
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

const list = (title: string, lines: string[], total: number) =>
  total === 0
    ? []
    : [
        [{ strong: DAILY_MAIL.count(title, total) }],
        ...lines.slice(0, SHOWN),
        ...(total > SHOWN ? [DAILY_MAIL.more(total - SHOWN)] : []),
      ]

async function linesOf(db: Db, where: Prisma.IssueWhereInput) {
  const issues = await db.issue.findMany({
    where,
    orderBy: { number: "asc" },
    take: SHOWN,
    select: NAMED,
  })
  return issues.map((issue) => issueLine(issue))
}

/** Null: nothing is open there, and nothing happened. */
async function aboutOrg(
  db: Db,
  orgId: string,
  since: Date,
  now: Date,
): Promise<EmailParagraph[] | null> {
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
  const [open, pulls, kept, merged, newCount, doneCount, otherCount, failed] =
    await Promise.all([
      issuesIn(db, orgId, [...STATES], now),
      listOpenPulls(
        db,
        orgId,
        { needsYou: true, apart: true, hideMerged: true, limit: SHOWN },
        now,
      ),
      confidentialPulls(db, [orgId]),
      mergedPulls(db, since, orgId),
      db.issue.count({ where: added }),
      db.issue.count({ where: done }),
      db.issue.count({ where: other }),
      db.fixRun.count({
        where: { orgId, state: "failed", finishedAt: { gte: since } },
      }),
    ])
  const pullsNeeding = pulls.needYou
  if (
    open.size + pullsNeeding + merged.length + failed === 0 &&
    newCount + doneCount + otherCount === 0
  ) {
    return null
  }

  const needing = [...open].filter(([, { state }]) => state === "needs_you")
  const named = await db.issue.findMany({
    where: { id: { in: needing.map(([id]) => id) } },
    orderBy: { number: "asc" },
    take: SHOWN,
    select: { id: true, ...NAMED },
  })
  const states = new Map<StateName, number>()
  for (const { state } of open.values()) {
    states.set(state, (states.get(state) ?? 0) + 1)
  }
  return [
    ...list(
      DAILY_MAIL.needYou,
      [
        ...named.map((issue) =>
          issueLine(issue, REASON[open.get(issue.id)!.reason](null)),
        ),
        ...pulls.items.map(
          (pull) =>
            kept.get(paths.pull(pull.repoId, pull.number)) ??
            pullLine(pull.repo, pull.number, pull.title),
        ),
      ],
      needing.length + pullsNeeding,
    ),
    ...list(DAILY_MAIL.done, await linesOf(db, done), doneCount),
    ...list(DAILY_MAIL.added, await linesOf(db, added), newCount),
    DAILY_MAIL.open(
      open.size,
      STATES.flatMap((state) => {
        const count = states.get(state)
        return count ? [[state, count] as const] : []
      }),
    ),
    ...(otherCount > 0
      ? [DAILY_MAIL.count(DAILY_MAIL.otherwise, otherCount)]
      : []),
    ...(merged.length > 0
      ? [DAILY_MAIL.count(DAILY_MAIL.merged, merged.length)]
      : []),
    ...(failed > 0 ? [DAILY_MAIL.count(DAILY_MAIL.failed, failed)] : []),
  ]
}

/** What an admin's summary says now. Null: there is nothing to say. */
export async function dailyText(
  db: Db,
  userId: string,
  now: Date,
): Promise<EmailParagraph[] | null> {
  const [orgs, last] = await Promise.all([
    db.organization.findMany({
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, name: true },
    }),
    db.adminMail.findFirst({
      where: { userId, event: DAILY, status: "sent" },
      orderBy: { sentAt: "desc" },
      select: { sentAt: true },
    }),
  ])
  const longest = new Date(now.getTime() - LONGEST_MS)
  const since =
    last?.sentAt && last.sentAt > longest
      ? last.sentAt
      : new Date(now.getTime() - DAY_MS)
  const text: EmailParagraph[] = []
  for (const org of orgs) {
    const about = await aboutOrg(db, org.id, since, now)
    if (!about) continue
    if (orgs.length > 1) text.push([{ strong: `— ${org.name} —` }])
    text.push(...about)
  }
  return text.length > 0 ? text : null
}
