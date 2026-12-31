import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { LIVE } from "@/lib/core/apps/live"
import type { Decider } from "@/lib/core/contracts/seams"
import { ingestReport } from "@/lib/core/intake/ingest"
import { ACTIVE_FIX } from "@/lib/core/issues/app-choice"
import { withIssueLock } from "@/lib/core/issues/lock"
import { apply } from "@/lib/core/review/execute"
import type { Db } from "@/lib/db"
import { FINDING, REFILE } from "@/lib/strings/findings"
import { forgeErrors } from "@/lib/strings/forge"

import { clean, FIXER_REPORTER, sameProblem, sendKeys } from "./findings"

/**
 * What a fixer filed is about another app than the one it went to. The issue
 * does not move: its reports are the first app's. The other app gets a new one
 * with words a person checked, and the first closes as its duplicate, so that
 * whatever waits for it waits for the new one. Where others reported it too, or
 * follow it, it stays open for them.
 */
export async function refileIssue(
  db: Db,
  input: {
    issueId: string
    appId: string
    /** What the other app gets, and all it gets. */
    text: string
    /** A person read the text and lets that app have it. */
    checked: boolean
    by: Decider
    now: Date
  },
): Promise<Result<{ number: number; closed: boolean }>> {
  const { issueId, appId, by, now } = input
  if (!input.checked) {
    return fail("INVALID", REFILE.notChecked, { field: "checked" })
  }
  const text = clean(input.text.split(/\r\n?|\n/))
  if (!text) return fail("INVALID", "The report is empty.", { field: "text" })
  return withIssueLock(issueId, async () => {
    const issue = await db.issue.findUnique({
      where: { id: issueId },
      include: {
        findings: { orderBy: [{ createdAt: "desc" }, { id: "desc" }] },
        reports: { include: { reporter: { select: { externalId: true } } } },
        watchers: { include: { reporter: { select: { externalId: true } } } },
      },
    })
    if (!issue) return fail("NOT_FOUND", forgeErrors.noIssue)
    const finding = issue.findings[0]
    if (!finding) return fail("CONFLICT", REFILE.notFiled)
    if (issue.status === "closed") return fail("CONFLICT", REFILE.closed)
    if (issue.appId === appId) {
      return fail("INVALID", REFILE.sameApp, { field: "app" })
    }
    const app = await db.app.findFirst({
      where: { ...LIVE, id: appId, orgId: issue.orgId },
    })
    if (!app) return fail("INVALID", FINDING.chooseApp, { field: "app" })
    const running = await db.fixRun.count({
      where: { issueId, state: { in: [...ACTIVE_FIX] } },
    })
    if (issue.status === "fix_running" || running > 0) {
      return fail("CONFLICT", forgeErrors.busy)
    }

    // As where a finding is filed: what is confidential joins nothing open.
    const { confidential } = issue
    const found = await sameProblem(db, finding, [app.id])
    const same = confidential && !found?.confidential ? null : found
    const line = FINDING.refiled(issue.number, by.name)
    const filed = await ingestReport(db, {
      appId,
      channel: "fixer",
      text,
      reporter: { externalId: FIXER_REPORTER },
      issueNumber: same?.number,
      confidential,
      filedBy: line,
      // A try that stopped half-way files it once all the same.
      sendKey: sendKeys.refiled(issueId, finding.id),
      now,
    })
    if (!filed.ok) return filed
    const target = filed.issue!

    const others = [...issue.reports, ...issue.watchers].some(
      ({ reporter }) => reporter.externalId !== FIXER_REPORTER,
    )
    if (!others) {
      const closed = await apply(
        db,
        {
          issueId,
          decision: {
            kind: "duplicate",
            duplicateOf: target.number,
            reasoning: REFILE.reason,
          },
          source: "human",
          by,
          now,
        },
        { acrossApps: true },
      )
      if (!closed.ok) return closed
    }

    const written = { authorId: by.userId, authorName: by.name, createdAt: now }
    await db.$transaction(async (tx) => {
      await tx.fixerFinding.updateMany({
        where: { issueId },
        data: { issueId: target.id },
      })
      // A run that named the issue itself waits for that one.
      const filedIt = { some: { issueId: target.id } }
      await tx.fixRun.updateMany({
        where: {
          waitingForIssueId: issueId,
          findings: filedIt,
          NOT: { waitedForIssues: { has: issueId } },
        },
        data: { waitingForIssueId: target.id },
      })
      await tx.pullRun.updateMany({
        where: { waitingForIssueId: issueId, findings: filedIt },
        data: { waitingForIssueId: target.id },
      })
      await tx.activityEntry.create({
        data: {
          ...written,
          issueId,
          type: "status",
          body: FINDING.sentTo(target.number, app.name),
        },
      })
      // A new issue says it from the start.
      if (filed.outcome === "merged" || filed.outcome === "reply") {
        await tx.activityEntry.create({
          data: { ...written, issueId: target.id, type: "status", body: line },
        })
      }
    })
    return ok({ number: target.number, closed: !others })
  })
}
