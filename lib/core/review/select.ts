import type { Db } from "@/lib/db"
import type { IssueStatus } from "@/lib/generated/prisma/client"

/** Which issues a run looks at. */

const REVIEWABLE: IssueStatus[] = ["new", "open", "waiting_reporter"]

export async function issuesToReview(
  db: Db,
  orgId: string,
): Promise<{ id: string; number: number }[]> {
  const issues = await db.issue.findMany({
    // One with no app yet has no rules to be reviewed by.
    where: { orgId, status: { in: REVIEWABLE }, appUndecided: false },
    orderBy: [{ lastReportAt: "asc" }, { number: "asc" }],
    select: {
      id: true,
      number: true,
      status: true,
      lastReviewedAt: true,
      reports: {
        orderBy: { createdAt: "desc" },
        select: { createdAt: true, confirmedAt: true },
        take: 5,
      },
      verdicts: {
        where: { state: { not: "replaced" } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { kind: true },
        take: 1,
      },
    },
  })
  return issues
    .filter((issue) => {
      const reviewed = issue.lastReviewedAt
      if (issue.status === "new" || !reviewed) return true
      const news = issue.reports.some(
        (report) => (report.confirmedAt ?? report.createdAt) > reviewed,
      )
      if (news) return true
      return issue.status === "open" && issue.verdicts[0]?.kind === "hold"
    })
    .map(({ id, number }) => ({ id, number }))
}
