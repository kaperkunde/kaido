import { LIVE } from "@/lib/core/apps/live"
import { hasNews } from "@/lib/core/intake/exact"
import { heldFor } from "@/lib/core/issues/held"
import { heardOn } from "@/lib/core/trust/evaluate"
import type { Db } from "@/lib/db"
import type { IssueStatus, Prisma } from "@/lib/generated/prisma/client"

import { stillWaits } from "./hold"

/** Which issues a run looks at. */

export const REVIEWABLE: IssueStatus[] = ["new", "open", "waiting_reporter"]

// One with no app yet has no rules to be reviewed by.
// A failing main branch is facts, and goes to a person (lib/core/main).
const judged = (orgId: string) =>
  ({
    orgId,
    app: LIVE,
    appUndecided: false,
    mainBranch: false,
    // The fixer keeps what it began on, and a person's hold is theirs to end.
    fixerSince: null,
    heldAt: null,
  }) satisfies Prisma.IssueWhereInput

/** Those held for another issue that no longer have to wait for it. */
export async function issuesFreed(
  db: Db,
  orgId: string,
): Promise<{ id: string; number: number }[]> {
  const freed: { id: string; number: number }[] = []
  for (const { id, number, waitsForId } of await heldFor(db, judged(orgId))) {
    if (!(await stillWaits(db, id, waitsForId))) freed.push({ id, number })
  }
  return freed
}

/** Those whose reporter answered: they wait for no schedule. */
export async function issuesAnswered(
  db: Db,
  orgId: string,
): Promise<{ id: string; number: number }[]> {
  const rows = await db.issue.findMany({
    where: { ...judged(orgId), status: "open", answeredAt: { not: null } },
    orderBy: [{ answeredAt: "asc" }, { number: "asc" }],
    select: { id: true, number: true, answeredAt: true, lastReviewedAt: true },
  })
  return rows
    .filter(
      (row) => !row.lastReviewedAt || row.answeredAt! > row.lastReviewedAt,
    )
    .map(({ id, number }) => ({ id, number }))
}

/** Something to read since the last review, from somebody who counts. */
async function newToReview(
  db: Db,
  issue: { id: string; orgId: string; appId: string },
  since: Date,
): Promise<boolean> {
  if (!(await hasNews(db, issue.id, since))) return false
  const heard = await heardOn(db, issue)
  return heard === null || hasNews(db, issue.id, since, heard)
}

export async function issuesToReview(
  db: Db,
  orgId: string,
  /** Only those no review has decided on yet. */
  onlyNew = false,
): Promise<{ id: string; number: number }[]> {
  const issues = await db.issue.findMany({
    where: {
      ...judged(orgId),
      status: onlyNew ? "new" : { in: REVIEWABLE },
    },
    orderBy: [{ lastReportAt: "asc" }, { number: "asc" }],
    select: {
      id: true,
      orgId: true,
      appId: true,
      number: true,
      status: true,
      lastReviewedAt: true,
      verdicts: {
        where: { state: { not: "replaced" } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { kind: true, waitsForId: true },
        take: 1,
      },
    },
  })
  const due: { id: string; number: number }[] = []
  for (const issue of issues) {
    const reviewed = issue.lastReviewedAt
    const [latest] = issue.verdicts
    if (
      issue.status === "new" ||
      !reviewed ||
      (issue.status === "open" &&
        latest?.kind === "hold" &&
        !(
          latest.waitsForId &&
          (await stillWaits(db, issue.id, latest.waitsForId))
        )) ||
      (await newToReview(db, issue, reviewed))
    ) {
      due.push({ id: issue.id, number: issue.number })
    }
  }
  return due
}
