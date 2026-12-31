import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Db } from "@/lib/db"
import { MERGE, OPINION, PULL_RUN, TRIAGE } from "@/lib/strings/pulls"

import { closePull } from "./close"
import { look } from "./look"
import { requestMerge } from "./merge"
import { protectedIn } from "./run"
import { sortedPulls, type Decision } from "./triage"

/**
 * One answer of a person to many pull requests, each named with the commit and
 * branch they saw. It goes through the same press of Merge or Close as a single
 * one (./merge, ./close), and gives none of the confirmations those can ask
 * for: whatever needs one is refused here, and decided on its own. Only what is
 * to be known about its issue (`acceptIssue`) can be accepted here.
 */

export type Choice = {
  repoId: string
  number: number
  action: Decision
  head: string
  base: string
  /** What about its issue the person accepted, for this one by itself. */
  acceptIssue?: string
}

/** Each takes several requests to the forge, one after another. */
export const CHOICES_MAX = 25

/**
 * would_do: only looked at. already: that merge was decided before. refused: it
 * needs another look or a decision of its own. failed: it may work later.
 */
export const OUTCOMES = [
  "would_do",
  "done",
  "already",
  "refused",
  "failed",
] as const
type Outcome = {
  outcome: (typeof OUTCOMES)[number]
  says: string
  runId: string | null
}

const WILL: Record<Decision, string> = {
  merge: TRIAGE.willMerge,
  fix: TRIAGE.willFix,
  close: TRIAGE.willClose,
}

const LATER = ["UNAVAILABLE", "RATE_LIMITED"]

type Input = {
  orgId: string
  choices: Choice[]
  /** Look at them and change nothing. */
  dryRun: boolean
  by: string
  mcp: boolean
  now: Date
}

async function decide(
  db: Db,
  { orgId, dryRun, by, mcp, now }: Input,
  choice: Choice,
  known: Awaited<ReturnType<typeof sortedPulls>>["all"],
): Promise<Result<Outcome>> {
  const { repoId, number, action, head, base } = choice
  const found = known.get(`${repoId}#${number}`)
  if (!found) return fail("NOT_FOUND", OPINION.notOpen)
  const { triaged, repo } = found
  if (triaged.head !== head || triaged.base !== base) {
    return fail("CONFLICT", MERGE.changed)
  }
  if (
    action !== "close" &&
    triaged.kind === "at_work" &&
    (triaged.merge || triaged.mergesItself)
  ) {
    const runId = triaged.merge?.runId ?? null
    return ok({ outcome: "already", says: triaged.reason, runId })
  }
  if (triaged.action !== action) {
    return fail("CONFLICT", TRIAGE.other(triaged.reason))
  }
  if (triaged.acceptIssue && choice.acceptIssue !== triaged.acceptIssue) {
    return fail("CONFLICT", TRIAGE.acceptIssue(triaged.acceptIssue))
  }

  const seen = await look(db, { repoId, prNumber: number })
  if (!seen.ok) return seen
  const { pr, linked, sha } = seen
  if (pr.merged) return fail("CONFLICT", MERGE.merged)
  if (pr.state === "closed") return fail("CONFLICT", PULL_RUN.closed)
  if (pr.draft) return fail("CONFLICT", MERGE.draft)
  if (sha !== head || pr.base !== base) return fail("CONFLICT", MERGE.changed)
  if (action !== "close") {
    const files = await protectedIn(db, repo, linked, { base, head })
    if (!files.ok) return files
    if (files.why) return fail("CONFLICT", TRIAGE.other(files.why))
  }
  if (dryRun) {
    return ok({ outcome: "would_do", says: WILL[action], runId: null })
  }

  if (action === "close") {
    const closed = await closePull(db, {
      orgId,
      repoId,
      number,
      head,
      base,
      by,
      mcp,
      now,
    })
    return closed.ok
      ? ok({ outcome: "done", says: PULL_RUN.state.closed, runId: null })
      : closed
  }
  const merge = await requestMerge(db, {
    orgId,
    repoId,
    number,
    head,
    base,
    fix: action === "fix",
    fixFirst: action === "fix" && triaged.toFix && !triaged.stuck,
    acceptNoChecks: false,
    by,
    mcp,
    now,
  })
  if (!merge.ok) return merge
  const { already, block, runId, state } = merge
  return ok({
    outcome: already ? "already" : "done",
    says:
      block?.title ??
      (state === "merged" ? PULL_RUN.state.merged : WILL[action]),
    runId,
  })
}

export async function decidePulls(
  db: Db,
  input: Input,
): Promise<Result<{ results: (Choice & Outcome)[] }>> {
  const keys = new Set<string>()
  for (const { repoId, number } of input.choices) {
    const key = `${repoId}#${number}`
    if (keys.has(key)) return fail("INVALID", TRIAGE.twice(number))
    keys.add(key)
  }
  const { all } = await sortedPulls(db, input.orgId, undefined, input.now)
  const results: (Choice & Outcome)[] = []
  let limited = false
  for (const choice of input.choices) {
    const not = (outcome: "refused" | "failed", says: string) =>
      results.push({ ...choice, outcome, says, runId: null })
    if (limited) {
      not("failed", TRIAGE.notTried)
      continue
    }
    try {
      const result = await decide(db, input, choice, all)
      if (result.ok) {
        const { outcome, says, runId } = result
        results.push({ ...choice, outcome, says, runId })
        continue
      }
      limited = result.code === "RATE_LIMITED"
      not(LATER.includes(result.code) ? "failed" : "refused", result.message)
    } catch (error) {
      // The others still get their answer, and what was done is told.
      console.error(
        "[pulls] decision failed",
        error instanceof Error ? error.name : "error",
      )
      not("failed", TRIAGE.unexpected)
    }
  }
  return ok({ results })
}
