import { LIVE } from "@/lib/core/apps/live"
import { nextIssueNumber } from "@/lib/core/counters"
import { ACTIVE_STATES } from "@/lib/core/fix/states"
import { queueRouting } from "@/lib/core/forge/route"
import { withIssueLock } from "@/lib/core/issues/lock"
import { notifyWatchers } from "@/lib/core/notify"
import type { Db, DbTx } from "@/lib/db"
import type { Outage, OutageMonitor } from "@/lib/generated/prisma/client"
import { OUTAGE_ISSUE, type OutageFacts } from "@/lib/strings/outages"
import { NOTICES } from "@/lib/strings/review"

/** The issue of an outage: made, gone on with, and closed by itself. */

export const OUTAGE_REPORTER = "kaido:outages"

export type Down = Outage & { monitor: OutageMonitor }

const namesOf = (outages: Down[]) => outages.map(({ monitor }) => monitor.name)

const note = (tx: DbTx, issueId: string, body: string, now: Date) =>
  tx.activityEntry.create({
    data: { issueId, type: "status", body, createdAt: now },
  })

/** The latest outage of each monitor on the issue, and how many there were. */
async function factsOf(tx: DbTx, issueId: string): Promise<OutageFacts[]> {
  const outages = await tx.outage.findMany({
    where: { issueId },
    orderBy: [{ startedAt: "asc" }, { id: "asc" }],
    include: { monitor: true },
  })
  const byMonitor = new Map<string, OutageFacts>()
  for (const { monitor, message, startedAt, endedAt } of outages) {
    byMonitor.set(monitor.id, {
      name: monitor.name,
      kind: monitor.kind,
      address: monitor.address,
      message,
      startedAt,
      endedAt,
      times: (byMonitor.get(monitor.id)?.times ?? 0) + 1,
    })
  }
  return [...byMonitor.values()]
}

/** The report says how things stand, in place of what it said before. */
async function writeFacts(tx: DbTx, issueId: string): Promise<OutageFacts[]> {
  const facts = await factsOf(tx, issueId)
  const title = OUTAGE_ISSUE.title(facts.map(({ name }) => name))
  await tx.report.updateMany({
    where: { issueId, channel: "monitor" },
    data: { text: OUTAGE_ISSUE.facts(title, facts) },
  })
  return facts
}

/** The app most of them belong to. Of equals, the first that went down. */
function appOf(outages: Down[]): string | null {
  const counts = new Map<string, number>()
  for (const { monitor } of outages) {
    if (!monitor.appId) continue
    counts.set(monitor.appId, (counts.get(monitor.appId) ?? 0) + 1)
  }
  let best: string | null = null
  for (const [appId, count] of counts) {
    if (best === null || count > counts.get(best)!) best = appId
  }
  return best
}

/** False while the organization has no live app: an issue belongs to one. */
export async function createIssue(
  db: Db,
  orgId: string,
  outages: Down[],
  now: Date,
): Promise<boolean> {
  const apps = await db.app.findMany({
    where: { ...LIVE, orgId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true },
    take: 2,
  })
  const known = appOf(outages) ?? (apps.length === 1 ? apps[0]!.id : null)
  const appId = known ?? apps[0]?.id
  if (!appId) return false
  // The AI issue reviewer chooses, as for an issue of a shared repository.
  const routing = known === null
  const title = OUTAGE_ISSUE.title(namesOf(outages))
  const issue = await db.$transaction(async (tx) => {
    const key = { appId, externalId: OUTAGE_REPORTER }
    const reporter = await tx.reporter.upsert({
      where: { appId_externalId: key },
      create: {
        ...key,
        // The key vouches for who sent it, not for what it says.
        trust: "verified_email",
        reportCount: 1,
        createdAt: now,
        lastSeenAt: now,
      },
      update: { reportCount: { increment: 1 }, lastSeenAt: now },
    })
    const issue = await tx.issue.create({
      data: {
        orgId,
        appId,
        number: await nextIssueNumber(tx, orgId),
        title,
        outage: true,
        kind: "bug",
        reviewedKind: "bug",
        appUndecided: routing,
        appRouting: routing,
        reportCount: outages.length,
        lastReportAt: now,
        createdAt: now,
      },
    })
    await tx.outage.updateMany({
      where: { id: { in: outages.map(({ id }) => id) } },
      data: { issueId: issue.id },
    })
    await tx.report.create({
      data: {
        appId,
        issueId: issue.id,
        reporterId: reporter.id,
        channel: "monitor",
        trust: "verified_email",
        text: title,
        mergeKind: "new",
        createdAt: now,
      },
    })
    await writeFacts(tx, issue.id)
    await tx.activityEntry.create({
      data: {
        issueId: issue.id,
        type: "created",
        body: OUTAGE_ISSUE.created,
        createdAt: now,
      },
    })
    return issue
  })
  if (routing) await queueRouting(db, issue.id)
  return true
}

/** Down again: the issue there is goes on, reopened if it was closed. */
export async function goOn(
  db: Db,
  issueId: string,
  outages: Down[],
  now: Date,
): Promise<void> {
  const routing = await withIssueLock(issueId, () =>
    db.$transaction(async (tx) => {
      const issue = await tx.issue.findUniqueOrThrow({ where: { id: issueId } })
      await tx.outage.updateMany({
        where: { id: { in: outages.map(({ id }) => id) } },
        data: { issueId },
      })
      const facts = await writeFacts(tx, issueId)
      const reopen = issue.status === "closed"
      const routing = reopen && issue.appUndecided
      await tx.issue.update({
        where: { id: issueId },
        data: {
          reportCount: { increment: outages.length },
          lastReportAt: now,
          ...(reopen
            ? {
                status: routing ? "new" : "open",
                appRouting: routing,
                closeReason: null,
                closedAt: null,
                openedAt: now,
                // Looked at again on the next run.
                lastReviewedAt: null,
              }
            : {}),
        },
      })
      const times = Math.max(...facts.map((monitor) => monitor.times))
      await note(tx, issueId, OUTAGE_ISSUE.again(namesOf(outages), times), now)
      return routing
    }),
  )
  if (routing) await queueRouting(db, issueId)
}

/** Another report that it is still down: it counts, and no more. */
export async function remind(
  db: Db,
  outage: Outage & { issueId: string },
  now: Date,
): Promise<void> {
  await withIssueLock(outage.issueId, () =>
    db.$transaction(async (tx) => {
      await writeFacts(tx, outage.issueId)
      await tx.issue.updateMany({
        where: { id: outage.issueId, status: { not: "closed" } },
        data: { reportCount: { increment: 1 }, lastReportAt: now },
      })
    }),
  )
}

/**
 * Up again: said on the issue, which closes once all it names are up. Not
 * while a fix is under way or waits for an answer: that ends it.
 */
export async function recovered(
  db: Db,
  outage: Down & { issueId: string },
  now: Date,
): Promise<void> {
  const { issueId } = outage
  await withIssueLock(issueId, async () => {
    const closed = await db.$transaction(async (tx) => {
      await tx.outage.update({
        where: { id: outage.id },
        data: { endedAt: now },
      })
      await writeFacts(tx, issueId)
      const ms = now.getTime() - outage.startedAt.getTime()
      await note(tx, issueId, OUTAGE_ISSUE.up(outage.monitor.name, ms), now)
      const down = await tx.outage.count({ where: { issueId, endedAt: null } })
      const fixes = await tx.fixRun.count({
        where: { issueId, state: { in: [...ACTIVE_STATES, "paused"] } },
      })
      if (down > 0 || fixes > 0) return false
      const { count } = await tx.issue.updateMany({
        // No fix is at work, as counted above: one may wait to be merged.
        where: { id: issueId, status: { not: "closed" } },
        data: {
          status: "closed",
          closeReason: "recovered",
          closedAt: now,
          appRouting: false,
        },
      })
      if (count === 0) return false
      await tx.verdict.updateMany({
        where: { issueId, state: "awaiting_review" },
        data: { state: "replaced" },
      })
      await note(tx, issueId, OUTAGE_ISSUE.closed, now)
      return true
    })
    // Nobody watches it unless a person merged somebody's report into it.
    if (closed) {
      await notifyWatchers(db, {
        issueId,
        kind: "closed",
        body: NOTICES.closed.recovered,
      })
    }
  })
}
