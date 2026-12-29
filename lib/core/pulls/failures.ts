import { z } from "zod"

import type {
  ForgeAdapter,
  ForgeCheckHistory,
  ForgeCheckRun,
  RepoName,
} from "@/lib/core/contracts/forge"
import { askDraftSchema } from "@/lib/core/contracts/ask"
import {
  FAILURES_MAX,
  failureKey,
  mayRetry,
  readFailures,
  seenInBatch,
  type FailedCheck,
} from "@/lib/core/fix/failures"
import { saidByBot } from "@/lib/core/forge/bots"
import type { PullRun } from "@/lib/generated/prisma/client"
import { PULL_RUN } from "@/lib/strings/pulls"

/**
 * What kept a pull request from its merge so far, kept with the run. A press
 * of Merge stays wanted while the reason changes. The same reason after two
 * tries in a row needs a person.
 */

const check = z.object({
  name: z.string(),
  url: z.string().nullable(),
  step: z.string().nullable(),
  error: z.string().nullable(),
  seen: seenInBatch.optional(),
})

const failure = z.object({
  /** code: checks or conflicts, which the fixer works on. */
  kind: z.enum(["code", "forge", "session"]),
  /** Conflicts, a refusal and a lost session are told as a check is. */
  checks: z.array(check),
  /** What the fixer did about it. Null: no session has ended since. */
  tried: z.string().nullable(),
  /** It was so before the fixer began: no try of its has failed at it. */
  given: z.boolean(),
  /** Conflicts that were gone after it: new ones since are no failed try. */
  solved: z.boolean().default(false),
})

export type PullFailure = z.output<typeof failure>

const KEPT = 20
const FILES_MAX = 15

export const failuresOf = (run: Pick<PullRun, "failures">): PullFailure[] =>
  z.array(failure).catch([]).parse(run.failures)

/** The checks and conflicts the fixer has yet to end a session on. */
export function untried(run: Pick<PullRun, "failures">): PullFailure | null {
  const last = failuresOf(run).findLast(({ kind }) => kind === "code")
  return last?.tried === null ? last : null
}

/** With one more, and whether Kaido goes on by itself. */
export function withFailure(
  run: Pick<PullRun, "failures">,
  kind: PullFailure["kind"],
  checks: FailedCheck[],
  given?: boolean,
): { failures: PullFailure[]; goOn: boolean; tooMany: boolean } {
  const before = failuresOf(run)
  const first = !before.some((row) => row.kind === "code")
  // Nothing was tried since: it is the same failure, read again.
  const same = kind === "code" ? untried(run) : null
  const rest = same
    ? before.toSpliced(
        before.findLastIndex((row) => row.kind === "code"),
        1,
      )
    : before
  const failures = [
    ...rest,
    {
      kind,
      checks,
      tried: null,
      given: given ?? same?.given ?? (kind === "code" && first),
      solved: false,
    },
  ].slice(-KEPT)
  const since = failures.slice(failures.findLastIndex((row) => row.given) + 1)
  const tooMany = since.filter((row) => !row.solved).length >= FAILURES_MAX
  const lastTwo = since.slice(-2)
  const again =
    lastTwo[0]?.solved || mayRetry(lastTwo.map((row) => failureKey(row.checks)))
  return { failures, goOn: !tooMany && again, tooMany }
}

/**
 * The forge says that it merges without conflicts now. Null: nothing new. What
 * failed beside them is only solved once the checks have passed too.
 */
export function withSolved(
  run: Pick<PullRun, "failures" | "baseRef">,
  passed: boolean,
): PullFailure[] | null {
  const rows = failuresOf(run)
  const index = rows.findLastIndex((row) => row.kind === "code")
  const last = rows[index]
  if (!last || last.tried === null || last.solved) return null
  const solved = passed
    ? last.checks.some(
        ({ name }) => name === PULL_RUN.conflictsWith(run.baseRef),
      )
    : onlyClash(last, run)
  return solved ? rows.with(index, { ...last, solved }) : null
}

/** Conflicts with the base branch were all that was wrong. */
export const onlyClash = (
  { checks }: Pick<PullFailure, "checks">,
  run: Pick<PullRun, "baseRef">,
): boolean =>
  checks.length > 0 &&
  checks.every(({ name }) => name === PULL_RUN.conflictsWith(run.baseRef))

/** Whether the newest failure was this very one. */
export function sameAsLast(
  run: Pick<PullRun, "failures">,
  kind: PullFailure["kind"],
  checks: FailedCheck[],
): boolean {
  const last = failuresOf(run).at(-1)
  return last?.kind === kind && failureKey(last.checks) === failureKey(checks)
}

/** A session ended: what it changed and what it said. */
export function withTry(
  run: Pick<PullRun, "failures">,
  { files, said }: { files: string[]; said: string | null },
): PullFailure[] {
  const changed = files.slice(0, FILES_MAX).join(", ")
  const more = files.length > FILES_MAX ? " and more" : ""
  const tried = [
    files.length > 0 ? `Changed ${changed}${more}.` : "Pushed nothing.",
    said ? `Reported: ${said}` : null,
  ]
    .filter(Boolean)
    .join(" ")
  const rows = failuresOf(run)
  const last = rows.findLastIndex((row) => row.kind === "code")
  return rows.map((row, index) => (index === last ? { ...row, tried } : row))
}

/** A person says to try again: what failed until now no longer counts. */
export const startOver = (run: Pick<PullRun, "failures">): PullFailure[] =>
  failuresOf(run).map((row, index, { length }) =>
    index === length - 1 ? { ...row, given: true } : row,
  )

/**
 * What a session asked about these conflicts before a person said to go on, for
 * the next one. The press took what it recommended.
 */
export function withAnswer(failures: PullFailure[], ask: unknown) {
  const read = askDraftSchema.partial().safeParse(ask ?? {})
  const { question, recommended } = read.success ? read.data : {}
  if (!question || recommended?.action !== "fix") return failures
  const { answer, then } = recommended
  const said = [
    `Asked a person: ${question}`,
    `Recommended to go on${answer || then ? `: ${[answer, then].filter(Boolean).join(". ")}` : "."}`,
    "The person then said to go on.",
  ].join(" ")
  return failures.map((row, index, { length }) =>
    index === length - 1
      ? { ...row, tried: [row.tried, said].filter(Boolean).join(" ") }
      : row,
  )
}

/** What is wrong with it now, as the forge tells it. */
export async function whatFails(
  { forge, repo }: { forge: ForgeAdapter; repo: RepoName },
  failing: ForgeCheckRun[],
  conflictsWith: string | null,
): Promise<FailedCheck[]> {
  const checks = await readFailures(forge, repo, failing)
  if (conflictsWith === null) return checks
  // Conflicts with something newer are other ones.
  const base = await forge.getBranch(repo, conflictsWith)
  const sha = base.ok ? base.branch?.sha.slice(0, 12) : null
  return [
    ...checks,
    {
      name: PULL_RUN.conflictsWith(conflictsWith),
      url: null,
      step: sha ? `at ${sha}` : null,
      error: null,
    },
  ]
}

/** For the card: the checks, and the first words of the first error. */
export function inWords(checks: FailedCheck[]): string {
  const names = checks.map((row) => row.name).join(", ")
  const error = checks.find((row) => row.error)?.error?.split("\n")[0]
  return error ? `${names} (${error.slice(0, 200)})` : names
}

/**
 * The checks that normally run on a pull request like this one. Null: nothing
 * tells. Its own commits tell best. Else what ran on most of those merged into
 * the same branch, so a check that only some changes set off is not waited
 * for.
 */
export function usualChecks({
  own,
  merged,
}: ForgeCheckHistory): string[] | null {
  const ran = (names: string[]) => names.filter((name) => !saidByBot(name))
  if (own) return ran(own)
  if (merged.length === 0) return null
  const checked = merged.map(ran).filter((names) => names.length > 0)
  return [...new Set(checked.flat())].filter(
    (name) =>
      checked.filter((names) => names.includes(name)).length * 2 >
      checked.length,
  )
}
