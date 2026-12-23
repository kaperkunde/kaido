import { CI_SETTLE_MS } from "@/lib/core/fix/machine"
import type { PullRun } from "@/lib/generated/prisma/client"
import type { FixState } from "@/lib/generated/prisma/enums"
import { WAITS } from "@/lib/strings/pulls"

import { WORKING } from "./claims"
import type { StoredPull } from "./snapshot"
import { isOver } from "./store"

/**
 * Whether a pull request can be merged now, and if not, what it waits for and
 * whose move that is.
 */

type Run = Pick<
  PullRun,
  "state" | "merge" | "acceptNoChecks" | "checkingAt" | "startSha" | "headSha"
> & { missingChecks: string[] }

export type Around = {
  /** The state of Kaido's fix run it came from. */
  fix: FixState | undefined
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

export type Standing = {
  /** Null: it is ready. The names of checks in it are untrusted. */
  waitsFor: string | null
  /** Nothing goes on until a person does or chooses something. */
  needsYou: boolean
}

const you = (waitsFor: string | null): Standing => ({
  waitsFor,
  needsYou: true,
})
/** The fixer, checks, a merge that was pressed or the next read goes on. */
const others = (waitsFor: string): Standing => ({ waitsFor, needsYou: false })

export function standing(pull: StoredPull, around: Around): Standing {
  const found = judge(pull, around)
  // Its session is about to go on, so there is nothing to do for now.
  return around.fix === "queued" ? { ...found, needsYou: false } : found
}

function judge(pull: StoredPull, { run, now, ...around }: Around): Standing {
  const required = notStarted(pull, around.requiredChecks)
  if (run && !isOver(run.state)) {
    if (run.state === "blocked") return you(WAITS.fixerAsks)
    return others(run.merge ? merging(pull, run, required, now) : WAITS.fixer)
  }
  if (pull.draft) return others(WAITS.draft)
  if (around.fix === "blocked") return you(WAITS.fixerAsks)
  if (around.fix && WORKING.includes(around.fix)) return others(WAITS.fixer)
  if (pull.conflicts) return you(WAITS.conflicts(pull.base))
  if (pull.checks === "failed") return you(WAITS.failed(pull.failed))
  if (pull.checks === "held") return others(WAITS.held)
  if (pull.checks === "running") return others(WAITS.running(pull.pending))
  if (pull.checks === "unknown") return others(WAITS.unknown)
  const missing = run?.headSha === pull.headSha ? run.missingChecks : []
  const absent = [...new Set([...required, ...missing])]
  if (absent.length > 0) return you(WAITS.absent(absent))
  if (pull.checks === "none") return you(WAITS.none)
  if (pull.review) return you(WAITS.review[pull.review])
  if (around.needsPerson) return you(WAITS.person)
  if (pull.rules) return you(WAITS.rules[pull.rules])
  return pull.conflicts === null ? others(WAITS.conflictsUnknown) : you(null)
}
