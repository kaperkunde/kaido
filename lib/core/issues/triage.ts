import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Decider, Triage } from "@/lib/core/contracts/seams"
import type { Db } from "@/lib/db"
import type { Issue, IssueKind, Severity } from "@/lib/generated/prisma/client"
import { TRIAGE } from "@/lib/strings/review"

import { withIssueLock } from "./lock"

/**
 * What kind of issue it is and, for a bug only, how bad. A person's choice
 * holds until they clear it; else the latest review's does.
 */

type Rating = Pick<
  Issue,
  | "kind"
  | "severity"
  | "kindByHand"
  | "severityByHand"
  | "reviewedKind"
  | "reviewedSeverity"
>

function rated(from: Rating): Rating {
  // A severity set by hand says it is a bug.
  const kind: IssueKind | null = from.kindByHand
    ? from.kind
    : from.severityByHand
      ? "bug"
      : from.reviewedKind
  const severity: Severity | null =
    kind !== "bug"
      ? null
      : from.severityByHand
        ? from.severity
        : from.reviewedSeverity
  return { ...from, kind, severity }
}

function columns(rating: Rating): Rating {
  const {
    kind,
    severity,
    kindByHand,
    severityByHand,
    reviewedKind,
    reviewedSeverity,
  } = rating
  return {
    kind,
    severity,
    kindByHand,
    severityByHand,
    reviewedKind,
    reviewedSeverity,
  }
}

/** The issue's columns after a review rated it. */
export function reviewedRating(issue: Rating, triage: Triage): Rating {
  return rated({
    ...columns(issue),
    reviewedKind: triage.kind,
    reviewedSeverity: triage.kind === "bug" ? triage.severity : null,
  })
}

/** A person sets one or both. Null: back to what the review says. */
export async function setTriage(
  db: Db,
  input: {
    issueId: string
    kind?: IssueKind | null
    severity?: Severity | null
    by: Decider
    now: Date
  },
): Promise<Result<{ kind: IssueKind | null; severity: Severity | null }>> {
  const { issueId, kind, severity } = input
  return withIssueLock(issueId, async () => {
    const issue = await db.issue.findUnique({ where: { id: issueId } })
    if (!issue) return fail("NOT_FOUND", "That issue does not exist.")
    const next = columns(issue)
    if (kind === null) next.kindByHand = false
    else if (kind !== undefined) {
      next.kind = kind
      next.kindByHand = true
      if (kind !== "bug") next.severityByHand = false
    }
    if (severity === null) next.severityByHand = false
    else if (severity !== undefined) {
      if (next.kindByHand && next.kind !== "bug") {
        return fail("INVALID", TRIAGE.bugOnly, { field: "severity" })
      }
      next.severity = severity
      next.severityByHand = true
    }
    const stored = rated(next)
    // Not a change to what a review read: one under way keeps its verdict.
    const { updatedAt } = issue
    const { count } = await db.issue.updateMany({
      where: { id: issueId, updatedAt },
      data: { ...stored, updatedAt },
    })
    if (count === 0) {
      await db.issue.update({ where: { id: issueId }, data: stored })
    }
    return ok({ kind: stored.kind, severity: stored.severity })
  })
}
