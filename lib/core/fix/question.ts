import type { FixRun, IssueStatus } from "@/lib/generated/prisma/client"
import type { VerdictSource } from "@/lib/generated/prisma/enums"
import { ABANDON } from "@/lib/strings/fix"

import { eventAt, timelineOf } from "./store"

/** What has become of a run's question to a person. */
export type QuestionState = "waiting" | "answered" | "ended"

/** What `questionOf` reads of the run's issue, as a Prisma select. */
export const questionSelect = {
  status: true,
  fixRuns: {
    select: {
      number: true,
      reproduceOnly: true,
      verdict: { select: { source: true } },
    },
  },
  activity: {
    where: { type: "fixer_comment" as const },
    select: { createdAt: true },
  },
}

type Issue = {
  status: IssueStatus
  fixRuns: {
    number: number
    reproduceOnly: boolean
    verdict: { source: VerdictSource } | null
  }[]
  /** The team's comments for the fixer. */
  activity: { createdAt: Date }[]
}

/**
 * Whether a paused run's question was answered while its repository could not
 * be fixed: it goes on by itself once it can (`resumeHeld`). An answer to an
 * earlier question does not count.
 */
export function answerHeld(run: Pick<FixRun, "state" | "timeline">): boolean {
  if (run.state !== "paused") return false
  const last = timelineOf(run).findLast(
    (entry) => entry.held || entry.event === ABANDON.asked,
  )
  return last?.held === true
}

/**
 * Null for a run that has no question. Derived, as what settles a question
 * happens to the issue or in a later run: the run's own row keeps its reason.
 */
export function questionOf(
  run: Pick<
    FixRun,
    | "number"
    | "state"
    | "abandonReason"
    | "reproduceOnly"
    | "timeline"
    | "updatedAt"
  >,
  issue: Issue,
): QuestionState | null {
  if (run.abandonReason !== "needs_person") return null
  const later = issue.fixRuns.filter(
    (row) =>
      row.number > run.number && (run.reproduceOnly || !row.reproduceOnly),
  )
  // A question about a fix stands on the issue; one from a run that only
  // reproduces leaves the issue as it is.
  const open = run.reproduceOnly
    ? issue.status !== "closed"
    : issue.status === "waiting_review" ||
      (run.state === "paused" && issue.status === "fix_running")
  if (open && later.length === 0) {
    return answerHeld(run) ? "answered" : "waiting"
  }
  const asked =
    eventAt(run, ABANDON.asked) ??
    eventAt(run, ABANDON.timeline) ??
    run.updatedAt
  return later.some((row) => row.verdict?.source === "human") ||
    issue.activity.some((comment) => comment.createdAt > asked)
    ? "answered"
    : "ended"
}
