import { liveRun } from "@/lib/core/fix/live"
import type { Decider } from "@/lib/core/contracts/seams"
import { copyRef, originOf } from "@/lib/core/trust/copies"
import { heardOn } from "@/lib/core/trust/evaluate"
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

/**
 * Why a person says whether it is opened again, for a newer issue that is no
 * trusted request, or null: only who asked for a trusted one starts it again.
 */
export const reopenNeedsPerson = async (
  db: Db,
  target: Issue,
): Promise<string | null> =>
  (await heardOn(db, target)) ? REOPEN.approval : null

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
