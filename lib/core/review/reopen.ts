import { oneLine } from "@/lib/core/fix/claude-sessions"
import { endApproval } from "@/lib/core/fix/end"
import { fromFixer } from "@/lib/core/fix/findings"
import { fromKeyless } from "@/lib/core/fix/keyless"
import { liveRun } from "@/lib/core/fix/live"
import { findingNeedsPerson } from "@/lib/core/fix/origin"
import { CLOSED_UNMERGED } from "@/lib/core/fix/states"
import { copyLogs } from "@/lib/core/intake/logs"
import { issueTitle } from "@/lib/core/issues/labels"
import type { Decider } from "@/lib/core/contracts/seams"
import { copyRef, originOf } from "@/lib/core/trust/copies"
import { trustedReports } from "@/lib/core/trust/evaluate"
import type { Db } from "@/lib/db"
import { Prisma, type Issue } from "@/lib/generated/prisma/client"
import { REOPEN } from "@/lib/strings/review"

/**
 * A duplicate of a closed issue that is not solved after all: the older issue
 * is opened again with what the newer one says, and the newer one closes into
 * it. Triage gets the older one back, also where the fixer had it.
 */

type Closed = Pick<Issue, "status" | "mainBranch" | "outage" | "number">

/** Why the older issue cannot be opened again, or null. */
export function cannotReopen(
  issue: Pick<Issue, "mainBranch" | "outage">,
  target: Closed,
): string | null {
  // Kaido opens and closes those by what it sees.
  return [issue, target].some((row) => row.mainBranch || row.outage)
    ? REOPEN.kaidos(target.number)
    : null
}

/** What is confidential never travels into an issue that others may see. */
export const takesReports = (
  issue: Pick<Issue, "confidential">,
  target: Pick<Issue, "confidential">,
): boolean => !issue.confidential || target.confidential

/** A person turned it down. That it is fixed can turn out to be wrong. */
async function turnedDown(db: Db, target: Issue): Promise<boolean> {
  if (target.closeReason === null || target.closeReason === "fixed") {
    return false
  }
  const last = await db.verdict.findFirst({
    where: { issueId: target.id, state: "executed" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  })
  return last?.source === "human" && last.kind === "close"
}

/** A run of it is not over, or left a pull request that nobody merged. */
async function unmerged(db: Db, target: Issue): Promise<boolean> {
  if (await liveRun(db, target.id)) return true
  const left = await db.fixRun.count({
    where: {
      issueId: target.id,
      reproduceOnly: false,
      prNumber: { not: null },
      state: { not: "merged" },
      OR: [{ outcome: null }, { outcome: { not: CLOSED_UNMERGED } }],
    },
  })
  return left > 0
}

/** Its own trust would start a fix that the newer report alone would not. */
async function startsOnTrust(
  db: Db,
  issue: Pick<Issue, "id">,
  target: Issue,
): Promise<boolean> {
  const app = await db.app.findUniqueOrThrow({
    where: { id: target.appId },
    select: {
      alwaysReviewFixes: true,
      org: { select: { askUntrusted: true } },
    },
  })
  return (
    (app.alwaysReviewFixes ||
      app.org.askUntrusted ||
      (await fromKeyless(db, issue.id)) ||
      // As for its own fix. Which repository the older one's is for is open.
      (await findingNeedsPerson(db, issue.id, null)) !== null) &&
    (await trustedReports(db, target)).length > 0
  )
}

/**
 * Why a person says whether it is opened again, for a newer issue that is no
 * trusted request, or null.
 */
export async function reopenNeedsPerson(
  db: Db,
  issue: Pick<Issue, "id">,
  target: Issue,
): Promise<string | null> {
  const why = (await turnedDown(db, target))
    ? "person"
    : (await unmerged(db, target))
      ? "unmerged"
      : (await startsOnTrust(db, issue, target))
        ? (await fromFixer(db, issue.id))
          ? "finding"
          : "trusted"
        : null
  if (!why) return null
  const first = await db.report.findFirst({
    where: { issueId: target.id },
    orderBy: { createdAt: "asc" },
    select: { text: true },
  })
  const title = oneLine(issueTitle(target.title, first?.text), 120)
  return REOPEN.asks({ ...target, title }, why)
}

/**
 * Without the older issue's lock, since the newer one's is held: it only writes
 * where that one is still closed.
 */
export async function reopenWith(
  db: Db,
  input: { issue: Issue; target: Issue; by?: Decider | null; now: Date },
): Promise<void> {
  const { issue, target, by, now } = input
  // A pull request that is still there is what it is at.
  const live = await liveRun(db, target.id)
  const reports = takesReports(issue, target)
    ? await db.report.findMany({
        where: { issueId: issue.id, pendingEmail: false },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      })
    : []
  const copies = reports.map(({ id, metadata, ...report }) => ({
    ...report,
    id: undefined,
    issueId: target.id,
    metadata: metadata ?? Prisma.DbNull,
    forgeRef: copyRef(originOf(report.forgeRef) ?? id, target.id),
    // The first one answers when it is sent again, and has the vector.
    sendKeyHash: null,
    needsEmbedding: false,
  }))
  await db.$transaction(async (tx) => {
    // A try that stopped half-way left them there.
    const there = await tx.report.findMany({
      where: {
        issueId: target.id,
        forgeRef: { in: copies.map((copy) => copy.forgeRef) },
      },
      select: { forgeRef: true },
    })
    const missing = copies.filter(
      (copy) => !there.some(({ forgeRef }) => forgeRef === copy.forgeRef),
    )
    await tx.report.createMany({ data: missing })
    const made = await tx.report.findMany({
      where: {
        issueId: target.id,
        forgeRef: { in: missing.map((copy) => copy.forgeRef) },
      },
      select: { id: true, forgeRef: true },
    })
    for (const { id, forgeRef } of made) {
      const from = copies.findIndex((copy) => copy.forgeRef === forgeRef)
      await copyLogs(tx, reports[from]!.id, id)
    }
    await tx.issue.update({
      where: { id: target.id },
      data: {
        reportCount: {
          increment: missing.filter((copy) => copy.kind === "report").length,
        },
        ...(missing.length > 0 ? { lastReportAt: now } : {}),
      },
    })
    const { count } = await tx.issue.updateMany({
      where: { id: target.id, status: "closed" },
      data: {
        ...(live
          ? { status: "fix_running" as const }
          : { status: "new" as const, fixerSince: null }),
        closeReason: null,
        closedAt: null,
        openedAt: now,
        heldAt: null,
        heldById: null,
        heldByName: null,
        lastReviewedAt: null,
      },
    })
    if (count === 0) return
    await endApproval(tx, target.id)
    await tx.activityEntry.create({
      data: {
        issueId: target.id,
        type: "status",
        authorId: by?.userId ?? null,
        authorName: by?.name ?? null,
        body: REOPEN.reopened(issue.number),
        createdAt: now,
      },
    })
  })
}
