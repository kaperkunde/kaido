import { trustedReports } from "@/lib/core/trust/evaluate"
import type { Db } from "@/lib/db"

/**
 * Whether all that led to an issue a fixer filed goes back to people whose
 * reports start a fix without a person: an admin, a trusted requester, or an
 * app that sent the report with its key. It follows each run a fixer filed the
 * issue in to what that run worked on, and so on, whoever approved a fix on the
 * way. What cannot be told counts as no.
 */
export async function fromTrusted(db: Db, issueId: string): Promise<boolean> {
  const seen = new Set<string>()
  const next = [issueId]
  while (next.length > 0) {
    const id = next.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    const before = await workedOn(db, id)
    if (!before) return false
    next.push(...before)
  }
  return true
}

/**
 * The issues that fixers worked on when they filed this one, or null: somebody
 * else has a word in it, or a run is not on record.
 */
async function workedOn(db: Db, issueId: string): Promise<string[] | null> {
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: issueId },
    include: {
      reports: {
        include: {
          reporter: { select: { blockedAt: true } },
          app: { select: { alwaysReviewFixes: true } },
        },
      },
      findings: {
        include: {
          fixRun: { select: { issueId: true } },
          pullRun: {
            select: {
              repoId: true,
              prNumber: true,
              repo: { select: { private: true } },
            },
          },
        },
      },
    },
  })
  if (issue.reports.length === 0) return null
  const trusted = await trustedReports(db, issue)
  // As for their own fix: a person reads what they added first.
  if (trusted.some((row) => row.replied)) return null
  const known = new Set(trusted.map((row) => row.reportId))
  const filed = issue.reports.filter((report) => report.channel === "fixer")
  const others = issue.reports.filter((report) => report.channel !== "fixer")
  const allMayStart = others.every(
    (report) =>
      known.has(report.id) ||
      (report.channel === "api" &&
        report.trust !== "anonymous" &&
        !report.reporter.blockedAt &&
        !report.app.alwaysReviewFixes),
  )
  // Each has its finding, or more than one once it was sent to another app.
  if (!allMayStart || issue.findings.length < filed.length) return null

  const before: string[] = []
  for (const { fixRun, pullRun } of issue.findings) {
    if (fixRun) {
      before.push(fixRun.issueId)
      continue
    }
    // Its session reads the comments, which anybody may write on a public one.
    if (pullRun?.repo.private !== true) return null
    const fixes = await db.fixRun.findMany({
      where: { repoId: pullRun.repoId, prNumber: pullRun.prNumber },
      select: { issueId: true },
    })
    if (fixes.length === 0) return null
    before.push(...fixes.map((fix) => fix.issueId))
  }
  return before
}
