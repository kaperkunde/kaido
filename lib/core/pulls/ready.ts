import { pullWaitsForMachine } from "@/lib/core/fix/free-machine"
import { CI_SETTLE_MS } from "@/lib/core/fix/machine"
import type { PullRun } from "@/lib/generated/prisma/client"
import type { FixState } from "@/lib/generated/prisma/enums"
import { MACHINE, OUTSIDE } from "@/lib/strings/fix"
import { CLOSE, DRAFT, WAITS } from "@/lib/strings/pulls"

import { droppedByRenovate } from "./dropped"
import type { StoredPull } from "./snapshot"
import {
  isOver,
  isStuck,
  restsUntil,
  waitsForIssue,
  waitsForTurn,
  waitsOutside,
} from "./store"
import { sameUpdate } from "./update"

/**
 * Whether a pull request can be merged now, and if not, what it waits for and
 * whose move that is.
 */

type Run = Pick<
  PullRun,
  | "state"
  | "merge"
  | "acceptNoChecks"
  | "checkingAt"
  | "startSha"
  | "headSha"
  | "blockedOn"
  | "title"
  | "closeWhy"
  | "awaits"
  | "outsideAt"
  | "outsideNote"
  | "waitingForIssueId"
  | "protectedFiles"
> & { missingChecks: string[] }

export type Around = {
  /** Kaido's fix run that still works on its branch or judges it. */
  fixRun: {
    number: number
    state: FixState
    /** It merges it without a press. */
    merges: boolean
    /** Its checks are queued: no machine is free. */
    queued?: boolean
    /** A person has to give the App one before it goes on. */
    permission?: boolean
  } | null
  /** It was opened, or labelled, for a person to look at first. */
  needsPerson: boolean
  /** Its fix run goes on by itself after another one. */
  turn?: boolean
  /** Its failed checks go back to its fix run's session by themselves. */
  repairs?: boolean
  /** Why it must not be merged yet, however green (./hold). */
  hold: string | null
  /** Kaido's opinion is still to come, or says to fix something first. */
  advice: "looking" | "fix" | null
  /** What a person has to do for the merge outside Kaido (./block). */
  block: string | null
  requiredChecks: string[]
  /** Why it is a draft, in a few sentences (./draft). */
  draft?: string | null
  /** The rule takes up what needs work here (./care). */
  care: boolean
  /** So it does with its conflicts, unasked (./conflicts). */
  solves?: boolean
  /** And with a bot's failing update (./updates). */
  updates?: boolean
  /** A bot's green update is judged by the rule, unasked (./updates). */
  judges?: boolean
  /** By the team's rule only time is in the way (./wait). */
  rests?: boolean
  /** The checks of a bot's release are started, unasked (./updates). */
  starts?: boolean
  /** Another pull request that makes the same update. */
  carried?: number | null
  /** What came of the fixer's try at the conflicts. Untrusted. */
  unsolved?: string | null
  /** The fixer's latest run on it, or the merge that was pressed. */
  run: Run | undefined
  now: Date
}

/** The checks that the last look at this commit missed. Null: no look yet. */
function awaited(run: Pick<PullRun, "awaits" | "headSha">): string[] | null {
  const { head, names } = Object(run.awaits) as Record<string, unknown>
  return head === run.headSha && Array.isArray(names) ? names.map(String) : null
}

export type Standing = {
  /**
   * Null: it is ready. The names of checks in it are untrusted, and so is what
   * the fixer says that it waits for or needs first.
   */
  waitsFor: string | null
  /** Nothing goes on until a person does or chooses something. */
  needsYou: boolean
  /** Only its conflicts are in the way, and the fixer solves them unasked. */
  solves?: true
  /** The same for the failing checks of a bot's update. */
  updates?: true
  /** Nothing is wrong with a bot's update, and the fixer judges it unasked. */
  judges?: true
  /** Only time is in the way by the rule. Then the fixer judges it again. */
  rests?: true
  /** The checks of a bot's release did not start: Kaido does that unasked. */
  starts?: true
}

const you = (waitsFor: string | null): Standing => ({
  waitsFor,
  needsYou: true,
})
/** The fixer, checks, a merge that was pressed or the next read goes on. */
const others = (waitsFor: string): Standing => ({ waitsFor, needsYou: false })

/** What a merge that was pressed waits for. */
function merging(
  pull: StoredPull,
  run: Run,
  absent: string[],
  block: string | null,
  now: Date,
): Standing {
  if (run.state === "merging") return others(WAITS.merging)
  const asks = run.protectedFiles.length > 0
  const fixer = asks ? WAITS.fixerThenPress : WAITS.fixerThenMerge
  if (run.state !== "checking") return others(fixer)
  if (waitsForIssue(run)) return others(WAITS.issueThenMerge)
  if (waitsForTurn(run)) return others(MACHINE.turn)
  if (isStuck(run)) return you(block ?? WAITS.you)
  // What is stored is about another commit than the one that waits.
  if (pull.headSha !== run.headSha) return others(WAITS.thenMerge([]))
  if (pull.checks !== "failed" && restsUntil(run, now)) {
    return others(asks ? WAITS.thenPress : WAITS.heldThenMerge)
  }
  // The next look sends it to the fixer.
  if (pull.checks === "failed" || pull.conflicts) return others(fixer)
  if (asks) return others(WAITS.thenPress)
  if (pullWaitsForMachine(run) && pull.checks === "running") {
    return others(WAITS.machine(true))
  }
  const missed = awaited(run)
  // What is stored about the pull request can be the newer of the two.
  const late = missed?.filter((name) => !pull.ran?.includes(name)) ?? []
  const names = [
    ...new Set([...pull.pending, ...pull.cancelled, ...absent, ...late]),
  ]
  const since = run.checkingAt ?? now
  const minutes = Math.ceil((+since + CI_SETTLE_MS - +now) / 60_000)
  // It says when only once it is known that nothing is missing.
  if (missed && names.length === 0) {
    if (pull.conflicts === null) return others(WAITS.conflictsUnknown)
    if (pull.checks === "passed") return others(WAITS.passedSoFar(minutes))
    // Accepted for the commit they saw, not for one the fixer made.
    if (
      pull.checks === "none" &&
      run.acceptNoChecks &&
      run.headSha === run.startSha
    ) {
      return others(WAITS.noChecksYet(minutes))
    }
  }
  return others(WAITS.thenMerge(names))
}

/** The repository's required checks that did not start on it. */
export function notStarted(
  { ran }: Pick<StoredPull, "ran">,
  required: string[],
): string[] {
  return ran ? required.filter((name) => !ran.includes(name)) : []
}

/** While a fix run has its branch. */
function fixing(
  { number, state, merges, queued, permission }: NonNullable<Around["fixRun"]>,
  pressed: boolean,
): Standing {
  if (state === "paused" || state === "blocked") {
    return you(WAITS.fixAsks(number))
  }
  if (permission) return you(MACHINE.permission)
  if (pressed) return others(WAITS.fixThenMerge(number))
  if (!merges) return others(WAITS.fixer)
  if (queued) return others(WAITS.machine(true))
  return others(
    ["waiting_ci", "branch_pushed", "waiting_outside"].includes(state)
      ? WAITS.mergesItself
      : WAITS.fixesAndMerges,
  )
}

/**
 * Why it can be closed, or null. The fixer's words are untrusted. `older`: it
 * looked at another commit than the newest, so it is only an offer.
 */
export function closeWhy(
  pull: Pick<StoredPull, "title" | "author" | "isBot" | "headSha" | "checks">,
  run: Pick<PullRun, "headSha" | "closeWhy" | "title"> | undefined,
): { why: string; older: boolean } | null {
  if (droppedByRenovate(pull)) return { why: CLOSE.dropped, older: false }
  return run?.closeWhy
    ? {
        why: run.closeWhy,
        older: run.headSha !== pull.headSha && !sameUpdate(run, pull),
      }
    : null
}

export function standing(
  pull: StoredPull,
  { run, now, ...around }: Around,
): Standing {
  const required = notStarted(pull, around.requiredChecks)
  if (run && !isOver(run.state)) {
    if (run.state === "blocked") return you(WAITS.fixerAsks)
    if (run.merge && run.state === "checking" && around.fixRun) {
      return fixing(around.fixRun, true)
    }
    if (waitsOutside(run)) {
      return others(
        WAITS.outside(
          run.outsideNote ?? OUTSIDE.noReason,
          run.merge && run.protectedFiles.length === 0,
        ),
      )
    }
    return run.merge
      ? merging(pull, run, required, around.block, now)
      : others(pullWaitsForMachine(run) ? WAITS.machine(false) : WAITS.fixer)
  }
  if (droppedByRenovate(pull)) return you(CLOSE.dropped)
  if (pull.draft) return others(around.draft ?? DRAFT.is)
  if (around.fixRun) return fixing(around.fixRun, false)
  if (around.turn) return others(MACHINE.turn)
  if (run?.waitingForIssueId && run.headSha === pull.headSha) {
    return others(WAITS.issue)
  }
  if (around.hold) return you(around.hold)
  if (closeWhy(pull, run)?.older === false) return you(WAITS.close)
  if (around.repairs) return others(WAITS.fixer)
  if (pull.conflicts) {
    return around.solves
      ? { ...others(WAITS.solves(pull.base)), solves: true }
      : you(WAITS.conflicts(pull.base, around.unsolved))
  }
  if (pull.checks === "failed") {
    if (!around.updates) return you(WAITS.failed(pull.failed))
    const waits = around.carried
      ? WAITS.sameUpdate(around.carried)
      : WAITS.updates
    return { ...others(waits), updates: true }
  }
  if (pull.checks === "held") return others(WAITS.held)
  if (pull.checks === "cancelled") {
    // A run that is over at this commit did not get them to run.
    const again = around.care && pull.ownBranch && run?.headSha !== pull.headSha
    const waits = WAITS.cancelled(pull.cancelled, again)
    return again ? others(waits) : you(waits)
  }
  if (pull.checks === "running") return others(WAITS.running(pull.pending))
  if (pull.checks === "unknown") return others(WAITS.unknown)
  if (around.starts) return { ...others(WAITS.starts), starts: true }
  const missing = run?.headSha === pull.headSha ? run.missingChecks : []
  const absent = [...new Set([...required, ...missing])]
  if (absent.length > 0) return you(WAITS.absent(absent))
  if (pull.checks === "none") return you(WAITS.none)
  if (pull.review) return you(WAITS.review[pull.review])
  if (around.needsPerson) return you(WAITS.person)
  if (around.rests) return { ...others(WAITS.rests), rests: true }
  // What the opinion says can hold it, so that comes first.
  if (around.judges) {
    return around.advice === "looking"
      ? others(WAITS.looking)
      : { ...others(WAITS.judges), judges: true }
  }
  if (pull.rules) return you(WAITS.rules[pull.rules])
  if (pull.conflicts === null) return others(WAITS.conflictsUnknown)
  if (around.advice === "looking") return others(WAITS.looking)
  return you(around.advice === "fix" ? WAITS.fixFirst : around.block)
}
