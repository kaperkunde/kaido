import { fixLimit, REASON, stateTitle, testedWith } from "@/lib/strings/state"
import type {
  CloseReason,
  FixState,
  IssueStatus,
} from "@/lib/generated/prisma/enums"

import { CI, UNFINISHED_STATES } from "@/lib/core/fix/states"

import type { Next, Owner, Reason, State, StateName, StateView } from "./types"

/**
 * The one place that says what an issue is at. It reads stored values only and
 * changes nothing, so the same row says the same on every screen.
 */

/** The merges that something is tested with (`lib/core/batches`). */
export type BatchFacts = {
  /** Null: in line for one. */
  id: string | null
  /** No machine has taken its tests up. */
  queued: boolean
  others: number[]
}

export type RunFacts = {
  state: FixState
  ciState: string | null
  /** It went as far as a session. */
  started: boolean
  limited: boolean
  /** It is in the queue of a repository with no free place: how many it has. */
  limit: number | null
  /** Its turn came, and something stopped it from starting. */
  stopped: boolean
  permission: boolean
  /** A person has to answer about a tool it asked for. */
  /** It asks for a repository or a tool that it does not have. */
  accessAsks: boolean
  toolAsks: boolean
  waitsForTools: boolean
  /** "Shop #12". */
  waitsForIssue: string | null
  /** That one is solved, and only its release is still to come. */
  waitsForRelease: boolean
  /** Its change is merged, and only the package's new version is missing. */
  waitsForPackage: string | null
  waitsForPull: string | null
  /** It was answered, and goes on once fixing is on. */
  answerHeld: boolean
  fixingOn: boolean
  repo: string
  createdAt: Date
  since: Date | null
  /** Of its pull request. */
  batch: BatchFacts | null
}

export type FixerFacts = {
  /** The one account all sessions run on: why none starts, or null. */
  pause: { reason: "usage" | "person"; by: string | null } | null
  signedOut: boolean
}

export type IssueFacts = {
  status: IssueStatus
  closeReason: CloseReason | null
  duplicateOf: string | null
  appUndecided: boolean
  appRouting: boolean
  fixerSince: Date | null
  heldAt: Date | null
  heldByName: string | null
  lastReviewedAt: Date | null
  answeredAt: Date | null
  createdAt: Date
  /** Opened again, or moved to another app. */
  openedAt: Date | null
  closedAt: Date | null
  /** A review has it in hand now. */
  reviewing: boolean
  /** When triage looks at it: from `reviewProgress`. */
  planned: "running" | "soon" | "scheduled" | "unscheduled" | "off"
  /** What is asked now: the newest, as an older one is replaced. */
  question: { by: Owner; ready: boolean; at: Date } | null
  /** The issue that a hold waits for. */
  waitsFor: { name: string; release: boolean; at: Date } | null
  /** The fixer's run that counts: the live one, else the newest. */
  run: RunFacts | null
  /** What its open pull request is at, where nothing else is left. */
  pull?: State | null
}

const at = (
  state: StateName,
  reason: Reason,
  owner: Owner,
  next: Next,
  since: Date | null = null,
  what: string | null = null,
): State => ({ state, reason, owner, next, what, since })

/** The same words for an issue and for its pull request. */
export const batchState = (
  { id, queued, others }: BatchFacts,
  owner: Owner,
  since: Date | null,
): State =>
  id === null
    ? at("fixing", "test_turn", owner, "nobody", since)
    : queued
      ? at("waiting", "machine", owner, "nobody", since)
      : at("fixing", "tests", owner, "nobody", since, testedWith(others))

/** What a run that is not over says. Null: it is over. */
export function runState(run: RunFacts, fixer: FixerFacts): State | null {
  const you = (reason: Reason) =>
    at("needs_you", reason, "fixer", "you", run.since)
  const works = (reason: Reason) =>
    at("fixing", reason, "fixer", "fixer", run.since)
  const waits = (reason: Reason, what: string | null = null) =>
    at("waiting", reason, "fixer", "nobody", run.since, what)

  if (run.accessAsks) return you("access")
  if (run.toolAsks) return you("tool")
  // Of a `branch_pushed` run too: its pull request waits for another's.
  if (run.waitsForPackage) return waits("package", run.waitsForPackage)
  if (run.waitsForIssue) {
    return waits(run.waitsForRelease ? "release" : "issue", run.waitsForIssue)
  }
  if (run.waitsForPull) return waits("pull_request", run.waitsForPull)
  if (run.waitsForTools) return works("working")
  switch (run.state) {
    case "queued":
    case "starting":
      if (!run.fixingOn && !run.started) return waits("fixing_off", run.repo)
      if (fixer.pause?.reason === "person") {
        return waits("fixer_paused", fixer.pause.by)
      }
      if (run.limited || fixer.pause) return waits("usage")
      if (fixer.signedOut) return you("signed_out")
      if (run.limit !== null) {
        return waits("fix_limit", fixLimit(run.repo, run.limit))
      }
      if (run.stopped) return waits("cannot_start")
      return works(run.state === "queued" ? "in_line" : "working")
    case "session_running":
    case "branch_pushed":
      return works("working")
    case "blocked":
      return you(run.permission ? "permission" : "session")
    case "waiting_ci":
      if (run.ciState === CI.queued) return waits("machine")
      if (run.ciState === CI.permission) return you("permission")
      return run.batch
        ? batchState(run.batch, "fixer", run.since)
        : works("tests")
    case "waiting_outside":
      return waits("outside")
    case "paused":
      return run.answerHeld ? waits("fixing_off", run.repo) : you("question")
    case "pr_for_human":
      // It goes on by itself after another one.
      if (run.ciState === CI.turn) return works("merge_turn")
      return you("merge")
    case "pr_open":
      return you("merge")
    default:
      return null
  }
}

export const isLive = (state: FixState) => UNFINISHED_STATES.includes(state)

const ENDED: Partial<Record<FixState, Reason>> = {
  cancelled: "stopped",
  branch_only: "no_pull_request",
  merged: "reopened",
}

const PLANNED: Record<IssueFacts["planned"], Reason> = {
  running: "reading",
  soon: "soon",
  scheduled: "scheduled",
  unscheduled: "unscheduled",
  off: "no_model",
}

export function issueState(issue: IssueFacts, fixer: FixerFacts): State {
  const owner: Owner = issue.fixerSince ? "fixer" : "triage"
  const { run, question } = issue

  if (issue.status === "closed") {
    const reason = issue.closeReason ?? "closed"
    return at(
      "done",
      reason,
      owner,
      "nobody",
      issue.closedAt,
      reason === "duplicate" ? issue.duplicateOf : null,
    )
  }
  if (issue.heldAt) {
    return at("on_hold", "held", owner, "you", issue.heldAt, issue.heldByName)
  }
  if (issue.appUndecided) {
    return issue.appRouting
      ? at("triage", "choosing_app", "triage", "triage", issue.createdAt)
      : at("needs_you", "app", "triage", "you", issue.createdAt)
  }
  if (issue.status === "waiting_reporter") {
    return at("waiting", "reporter", owner, "reporter", issue.lastReviewedAt)
  }

  // In line it is still triage's: the fixer has it once its run starts.
  const theirs = run && runState(run, fixer)
  const own =
    theirs && theirs.state !== "needs_you" ? { ...theirs, owner } : theirs
  const live = own?.reason === "merge" ? (issue.pull ?? own) : own
  if (issue.status === "waiting_review" && question) {
    const asks = question.ready
      ? at("needs_you", "question", question.by, "you", question.at)
      : at(
          question.by === "triage" ? "triage" : "fixing",
          "writing",
          question.by,
          question.by,
          question.at,
        )
    // An answer that waits for fixing is no question any more.
    if (!live || (live.state === "needs_you" && live.reason === "question")) {
      return asks
    }
    if (live.state !== "needs_you" && live.reason !== "fixing_off") return asks
  }
  if (live) return live
  if (issue.waitsFor) {
    const { name, release, at: since } = issue.waitsFor
    return at(
      "waiting",
      release ? "release" : "issue",
      owner,
      "nobody",
      since,
      name,
    )
  }
  const { answeredAt } = issue
  const since = run?.since ?? issue.fixerSince
  // The next tick lets the fixer go on with it (`fix/answered.ts`).
  if (issue.fixerSince && answeredAt && (!since || answeredAt > since)) {
    return at("fixing", "in_line", "fixer", "fixer", answeredAt)
  }
  // Over, and the issue is not: no review of a later time took it up, and it
  // was not given back to triage since.
  const ended =
    run &&
    !(issue.openedAt && run.createdAt <= issue.openedAt) &&
    !(answeredAt && run.since && answeredAt > run.since) &&
    (!issue.lastReviewedAt || !run.since || run.since >= issue.lastReviewedAt)
  if (issue.fixerSince || ended) {
    const reason = run ? (ENDED[run.state] ?? "failed") : "reopened"
    return at("needs_you", reason, "fixer", "you", since)
  }
  const reason: Reason = issue.reviewing
    ? "reading"
    : issue.answeredAt &&
        (!issue.lastReviewedAt || issue.answeredAt > issue.lastReviewedAt)
      ? "answered"
      : PLANNED[issue.planned]
  return at(
    "triage",
    reason,
    owner,
    // Only a press starts it.
    reason === "unscheduled" || reason === "no_model" ? "you" : "triage",
    issue.lastReviewedAt ?? issue.createdAt,
  )
}

export const stateView = ({
  state,
  reason,
  owner,
  next,
  what,
  since,
}: State): StateView => ({
  state,
  reason,
  owner,
  next,
  what,
  title: stateTitle(state, owner),
  says: REASON[reason](what),
  since: since?.toISOString() ?? null,
})
