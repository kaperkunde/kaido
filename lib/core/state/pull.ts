import type { PullRunState } from "@/lib/generated/prisma/enums"

import type { DraftWhy } from "@/lib/core/pulls/draft"
import { fixLimit } from "@/lib/strings/state"

import { batchState, type BatchFacts, type FixerFacts } from "./issue"
import type { Next, Owner, Reason, State, StateName } from "./types"

/**
 * What a pull request is at, in the same six states as an issue. The fixer's
 * newest run on it goes first, then the fix run it came from, then what there
 * is to say about the pull request itself (`pulls/ready.ts`).
 */

export type PullRunFacts = {
  state: PullRunState
  /** Its session ran, now or before. */
  worked: boolean
  limited: boolean
  /** As on a fix run (`RunFacts`), with the name of its repository. */
  limit: { repo: string; places: number } | null
  stopped: boolean
  permission: boolean
  /** Only a person can get its merge on. */
  stuck: boolean
  /** What stops it is outside the code (`pulls/block.ts`). */
  blocked: boolean
  waitsForIssue: string | null
  turn: boolean
  outside: boolean
  machine: boolean
  /** The update has to get older first. */
  rests: boolean
  since: Date
}

export type PullFacts = {
  merged: boolean
  closed: boolean
  held: { by: string | null; at: Date } | null
  run: PullRunFacts | null
  /** Of the fix run it came from, unless that is over. */
  fix: State | null
  /** A person opened it: triage has it until the fixer works on it. */
  byPerson: boolean
  batch: BatchFacts | null
  needsYou: boolean
  /** The answer to what is asked would merge it. */
  asksMerge: boolean
  blocked: boolean
  /** Why it is one still. Null: it is no draft. */
  draft: Pick<DraftWhy, "by" | "what"> | null
  /** Its checks run. */
  testing: boolean
  /** The fixer takes it up by itself: now, or what it leaves it for. */
  solves: "now" | "update_bot" | "author" | "day_limit" | "pull_request" | null
  /** The pull request that comes first, with `pull_request`. */
  after?: string
  /** By the team's rule only time is in the way. */
  rests?: boolean
  /** Triage is still reading it. */
  looking: boolean
  createdAt: Date
}

export function pullState(pull: PullFacts, fixer: FixerFacts): State {
  const { run, fix } = pull
  // What a bot or the fixer itself opened is the fixer's from the start.
  const owner: Owner = !pull.byPerson || fix || run?.worked ? "fixer" : "triage"
  const at = (
    state: StateName,
    reason: Reason,
    next: Next,
    since: Date | null = run?.since ?? fix?.since ?? pull.createdAt,
    what: string | null = null,
  ): State => ({ state, reason, owner, next, what, since })

  if (pull.merged) return at("done", "merged", "nobody")
  if (pull.closed) return at("done", "closed", "nobody")
  if (pull.held) {
    return at("on_hold", "held", "you", pull.held.at, pull.held.by)
  }
  const working = run && pullRunState(run, pull, fixer)
  // A merge that waits for the fix run says what that one is at.
  const waitsForFix = fix && fix.reason !== "merge" && run?.state === "checking"
  if (working && !waitsForFix) return working
  if (fix && fix.reason !== "merge") return fix
  if (pull.batch) {
    return batchState(
      pull.batch,
      owner,
      run?.since ?? fix?.since ?? pull.createdAt,
    )
  }
  if (pull.needsYou) {
    return at(
      "needs_you",
      pull.blocked ? "blocked_merge" : pull.asksMerge ? "merge" : "question",
      "you",
    )
  }
  if (pull.draft) {
    const { by, what } = pull.draft
    const reason = by === "unknown" ? "draft" : by
    return at("waiting", reason, "nobody", undefined, what)
  }
  if (pull.rests) return at("waiting", "rule_time", "nobody")
  if (pull.looking) {
    return { ...at("triage", "reading", "triage"), owner: "triage" }
  }
  if (pull.solves === "now") return at("fixing", "in_line", "fixer")
  if (pull.solves) {
    return at("waiting", pull.solves, "nobody", undefined, pull.after)
  }
  if (pull.testing) return at("fixing", "tests", "nobody")
  if (fix) return fix
  return at("waiting", "forge", "nobody")
}

/** Of a run that is not over, else null. */
function pullRunState(
  run: PullRunFacts,
  { byPerson, batch }: Pick<PullFacts, "byPerson" | "batch">,
  fixer: FixerFacts,
): State | null {
  // A merge alone is no fixer's: only its session makes the pull request so.
  const owner: Owner =
    !byPerson || run.worked || !["checking", "merging"].includes(run.state)
      ? "fixer"
      : "triage"
  const at = (
    state: StateName,
    reason: Reason,
    next: Next,
    what: string | null = null,
  ): State => ({ state, reason, owner, next, what, since: run.since })

  switch (run.state) {
    case "queued":
    case "starting":
      if (fixer.pause?.reason === "person") {
        return at("waiting", "fixer_paused", "nobody", fixer.pause.by)
      }
      if (run.limited || fixer.pause) return at("waiting", "usage", "nobody")
      if (fixer.signedOut) return at("needs_you", "signed_out", "you")
      if (run.limit) {
        const { repo, places } = run.limit
        return at("waiting", "fix_limit", "nobody", fixLimit(repo, places))
      }
      if (run.stopped) return at("waiting", "cannot_start", "nobody")
      return at(
        "fixing",
        run.state === "queued" ? "in_line" : "working",
        "fixer",
      )
    case "running":
      return at("fixing", "working", "fixer")
    case "blocked":
      return at("needs_you", run.permission ? "permission" : "session", "you")
    case "merging":
      return at("fixing", "merging", "fixer")
    case "checking":
      if (run.waitsForIssue) {
        return at("waiting", "issue", "nobody", run.waitsForIssue)
      }
      if (run.rests) return at("waiting", "update_age", "nobody")
      if (run.turn) return at("fixing", "merge_turn", "fixer")
      if (batch && !run.stuck) return batchState(batch, owner, run.since)
      if (run.stuck) {
        return at("needs_you", run.blocked ? "blocked_merge" : "failed", "you")
      }
      if (run.outside) return at("waiting", "outside", "nobody")
      if (run.machine) return at("waiting", "machine", "nobody")
      return at("fixing", "tests", "nobody")
    default:
      return null
  }
}
