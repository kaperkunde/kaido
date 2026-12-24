import { LIVE } from "@/lib/core/apps/live"
import { hasNews } from "@/lib/core/intake/exact"
import type { Db } from "@/lib/db"
import type { IssueStatus } from "@/lib/generated/prisma/client"

/** Which issues a run looks at. */

const REVIEWABLE: IssueStatus[] = ["new", "open", "waiting_reporter"]

export async function issuesToReview(
  db: Db,
  orgId: string,
  /** Only those no review has decided on yet. */
  onlyNew = false,
): Promise<{ id: string; number: number }[]> {
  const issues = await db.issue.findMany({
    // One with no app yet has no rules to be reviewed by.
    // A failing main branch is facts, and goes to a person (lib/core/main).
    where: {
      orgId,
      app: LIVE,
      status: onlyNew ? "new" : { in: REVIEWABLE },
      appUndecided: false,
      mainBranch: false,
    },
    orderBy: [{ lastReportAt: "asc" }, { number: "asc" }],
    select: {
      id: true,
      number: true,
      status: true,
      lastReviewedAt: true,
      verdicts: {
        where: { state: { not: "replaced" } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { kind: true },
        take: 1,
      },
    },
  })
  const due: { id: string; number: number }[] = []
  for (const issue of issues) {
    const reviewed = issue.lastReviewedAt
    if (
      issue.status === "new" ||
      !reviewed ||
      (issue.status === "open" && issue.verdicts[0]?.kind === "hold") ||
      (await hasNews(db, issue.id, reviewed))
    ) {
      due.push({ id: issue.id, number: issue.number })
    }
  }
  return due
}
