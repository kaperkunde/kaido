import { LIVE, OF_LIVE_APP } from "@/lib/core/apps/live"
import type { Db } from "@/lib/db"
import type { OutageKey } from "@/lib/generated/prisma/client"

import { createIssue, goOn, recovered, remind, type Down } from "./issue"
import type { KumaEvent } from "./kuma"
import { seenMonitor, withOutages } from "./monitors"

/**
 * When an outage becomes an issue. The webhook only writes down what is up or
 * down; the minute's tick makes the issues, so a restart in between is none.
 * All times are Kaido's own: when it was told.
 */

const MINUTE = 60_000
/** Back within this, and there is no issue. */
export const WAIT_MS = 3 * MINUTE
/** Down within this of the first one: one issue for all. */
export const TOGETHER_MS = 2 * MINUTE
/** Down again this soon after the issue closed: the same issue. */
export const SAME_ISSUE_MS = 7 * 24 * 60 * MINUTE

/**
 * The monitors that make issues. One of an archived app waits: it makes its
 * issue if it is still down when the app is brought back.
 */
const WATCHED = {
  ignored: false,
  key: { revokedAt: null },
  OR: [{ appId: null }, { app: LIVE }],
}

export async function handleEvent(
  db: Db,
  key: OutageKey,
  event: KumaEvent,
  now: Date,
): Promise<void> {
  await withOutages(key.orgId, async () => {
    const monitor = await seenMonitor(db, key, event, now)
    const current = await db.outage.findFirst({
      where: { monitorId: monitor.id, endedAt: null },
      include: { issue: { select: { status: true, closeReason: true } } },
    })
    if (event.status === "up") {
      if (!current) return
      const { issue: _, ...outage } = current
      const { issueId } = outage
      if (issueId) await recovered(db, { ...outage, monitor, issueId }, now)
      else await db.outage.delete({ where: { id: outage.id } })
      return
    }
    // One that is ignored still ends: its issue may be open.
    if (monitor.ignored) return
    const { message } = event
    const start = () =>
      db.outage.create({
        data: { monitorId: monitor.id, message, startedAt: now },
      })
    if (!current) {
      await start()
      return
    }
    // Closed while it was down. As fixed, but it is not; or it was up in
    // between and Kaido was not told. Otherwise a person let it be.
    if (
      current.issue?.status === "closed" &&
      (event.changed || current.issue.closeReason === "fixed")
    ) {
      await db.outage.update({
        where: { id: current.id },
        data: { endedAt: now },
      })
      await start()
      return
    }
    const outage = await db.outage.update({
      where: { id: current.id },
      data: { message },
    })
    const { issueId } = outage
    if (issueId) await remind(db, { ...outage, issueId }, now)
  })
}

/** The closed issue that these go on in, if they were down lately. */
async function closedBefore(
  db: Db,
  orgId: string,
  outages: Down[],
  now: Date,
): Promise<string | null> {
  const issues = await db.issue.findMany({
    where: {
      ...OF_LIVE_APP,
      orgId,
      outage: true,
      status: "closed",
      // One a person closed for another reason is done with.
      closeReason: { in: ["recovered", "fixed"] },
      closedAt: { gte: new Date(now.getTime() - SAME_ISSUE_MS) },
      outages: {
        some: { monitorId: { in: outages.map((row) => row.monitorId) } },
      },
    },
    orderBy: { closedAt: "desc" },
    include: { outages: { select: { monitorId: true } } },
  })
  const [only, other] = outages
  const found = issues.find((issue) => {
    // One service down is another matter than the server they share.
    const several = new Set(issue.outages.map((row) => row.monitorId)).size > 1
    if (several !== Boolean(other)) return false
    // A person gave it to another app since.
    const { appId } = only!.monitor
    return several || !appId || appId === issue.appId || issue.appUndecided
  })
  return found?.id ?? null
}

async function raise(db: Db, orgId: string, now: Date): Promise<number> {
  const waiting = await db.outage.findMany({
    where: {
      endedAt: null,
      issueId: null,
      monitor: { ...WATCHED, orgId },
    },
    orderBy: [{ startedAt: "asc" }, { id: "asc" }],
    include: { monitor: true },
  })
  const isDue = (outage: Down) =>
    now.getTime() - outage.startedAt.getTime() >= WAIT_MS
  let raised = 0

  // A monitor with an open issue never gets a second one.
  let left: Down[] = []
  const joining = new Map<string, Down[]>()
  for (const outage of waiting) {
    const open = await db.issue.findFirst({
      where: {
        // Nobody sees an archived app's.
        ...OF_LIVE_APP,
        orgId,
        outage: true,
        status: { not: "closed" },
        outages: { some: { monitorId: outage.monitorId } },
      },
      orderBy: { number: "desc" },
      select: { id: true },
    })
    if (!open) left.push(outage)
    else if (isDue(outage)) {
      joining.set(open.id, [...(joining.get(open.id) ?? []), outage])
    }
  }
  for (const [issueId, outages] of joining) {
    await goOn(db, issueId, outages, now)
    raised++
  }

  for (let first = left[0]; first && isDue(first); first = left[0]) {
    const until = first.startedAt.getTime() + TOGETHER_MS
    // Sorted by when they went down, and all of these are known by now.
    const together = left.filter((row) => row.startedAt.getTime() <= until)
    left = left.slice(together.length)
    const before = await closedBefore(db, orgId, together, now)
    if (before) await goOn(db, before, together, now)
    else if (!(await createIssue(db, orgId, together, now))) continue
    raised++
  }
  return raised
}

/** Once a minute: what has been down long enough becomes an issue. */
export async function tick(db: Db, now: Date): Promise<string> {
  const due = await db.outage.findMany({
    where: {
      endedAt: null,
      issueId: null,
      startedAt: { lte: new Date(now.getTime() - WAIT_MS) },
      monitor: WATCHED,
    },
    select: { monitor: { select: { orgId: true } } },
  })
  let raised = 0
  for (const orgId of new Set(due.map(({ monitor }) => monitor.orgId))) {
    raised += await withOutages(orgId, () => raise(db, orgId, now))
  }
  return raised === 0 ? "idle" : `${raised} raised`
}
