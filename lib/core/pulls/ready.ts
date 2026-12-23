import { CI_SETTLE_MS } from "@/lib/core/fix/machine"
import type { PullRun } from "@/lib/generated/prisma/client"
import { WAITS } from "@/lib/strings/pulls"

import type { StoredPull } from "./snapshot"
import { isOver } from "./store"

/** Whether a pull request can be merged now, and if not, what it waits for. */

type Run = Pick<
  PullRun,
  "state" | "merge" | "acceptNoChecks" | "checkingAt" | "startSha" | "headSha"
> & { missingChecks: string[] }

export type Around = {
  /** Kaido's fix run still works on its branch or judges it. */
  fixRunning: boolean
  /** It was opened, or labelled, for a person to look at first. */
  needsPerson: boolean
  requiredChecks: string[]
  /** The fixer's latest run on it, or the merge that was pressed. */
  run: Run | undefined
  now: Date
}

/** What a merge that was pressed waits for. */
function merging(
  pull: StoredPull,
  run: Run,
  absent: string[],
  now: Date,
): string {
  if (run.state === "merging") return WAITS.merging
  if (run.state !== "checking") return WAITS.fixerThenMerge
  // What is stored is about another commit than the one that waits.
  if (pull.headSha !== run.headSha) return WAITS.thenMerge([])
  const names = [...new Set([...pull.pending, ...absent])]
  const since = run.checkingAt ?? now
  const minutes = Math.ceil((+since + CI_SETTLE_MS - +now) / 60_000)
  if (names.length === 0) {
    if (pull.checks === "passed") return WAITS.passedSoFar(minutes)
    // Accepted for the commit they saw, not for one the fixer made.
    if (
      pull.checks === "none" &&
      run.acceptNoChecks &&
      run.headSha === run.startSha
    ) {
      return WAITS.noChecksYet(minutes)
    }
  }
  return WAITS.thenMerge(names)
}

/** The repository's required checks that did not start on it. */
export function notStarted(
  { ran }: Pick<StoredPull, "ran">,
  required: string[],
): string[] {
  return ran ? required.filter((name) => !ran.includes(name)) : []
}

/** Null: it is ready. The names of checks in it are untrusted. */
export function waitsFor(
  pull: StoredPull,
  { run, now, ...around }: Around,
): string | null {
  const required = notStarted(pull, around.requiredChecks)
  if (run && !isOver(run.state)) {
    if (run.state === "blocked") return WAITS.fixerAsks
    return run.merge ? merging(pull, run, required, now) : WAITS.fixer
  }
  if (pull.draft) return WAITS.draft
  if (around.fixRunning) return WAITS.fixer
  if (pull.conflicts) return WAITS.conflicts(pull.base)
  if (pull.checks === "failed") return WAITS.failed(pull.failed)
  if (pull.checks === "held") return WAITS.held
  if (pull.checks === "running") return WAITS.running(pull.pending)
  if (pull.checks === "unknown") return WAITS.unknown
  const missing = run?.headSha === pull.headSha ? run.missingChecks : []
  const absent = [...new Set([...required, ...missing])]
  if (absent.length > 0) return WAITS.absent(absent)
  if (pull.checks === "none") return WAITS.none
  if (pull.review) return WAITS.review[pull.review]
  if (around.needsPerson) return WAITS.person
  if (pull.rules) return WAITS.rules[pull.rules]
  return pull.conflicts === null ? WAITS.conflictsUnknown : null
}
