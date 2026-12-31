import type { State } from "@/lib/core/state/types"
import type { Db } from "@/lib/db"
import { PULL_RUN } from "@/lib/strings/pulls"

import { untried } from "./failures"
import { storedPulls, type StoredPull } from "./snapshot"
import { restsUntil } from "./store"

/**
 * Whose conflicts are solved first. Of pull requests into one branch that
 * change the same files, each merge brings the others into conflict again. So
 * only one is got ready at a time: solving the others' would be in vain once it
 * is merged.
 */

/** So long one waits for another. After that its conflicts are solved anyway. */
export const TURN_MS = 24 * 60 * 60_000

type Place = Pick<StoredPull, "number" | "base" | "files"> & { repoId: string }

const inTheWay = (one: Place, other: Place): boolean =>
  one.repoId === other.repoId &&
  one.number !== other.number &&
  one.base === other.base &&
  Boolean(other.files?.some((file) => one.files?.includes(file)))

/** What one is at that is about to be merged, or that a person can merge now. */
const NEARLY: State["reason"][] = [
  "merge",
  "reading",
  "in_line",
  "working",
  "tests",
  "machine",
  "test_turn",
  "merge_turn",
  "merging",
]

/** Whether a merge of it is what comes next, so that others wait for it. */
export function comesFirst(
  { state, reason }: State,
  {
    draft,
    checks,
    conflicts,
  }: Pick<StoredPull, "draft" | "checks" | "conflicts">,
): boolean {
  if (draft || checks === "failed" || state === "on_hold") return false
  // After a merge the forge looks for conflicts again.
  if (reason === "forge") return conflicts === null
  return reason === "merge" ? conflicts !== true : NEARLY.includes(reason)
}

/**
 * Which of those with conflicts wait, and for which pull request. `first` are
 * the others that come first; among themselves the oldest does.
 */
export function waitingTurns<
  T extends Place & Pick<StoredPull, "createdAt" | "conflictsSince">,
>(
  conflicting: T[],
  first: Place[],
  now: Date,
): Map<T, { number: number; until: Date }> {
  const ahead = [...first]
  const waits = new Map<T, { number: number; until: Date }>()
  const oldest = conflicting.toSorted(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.number - b.number,
  )
  for (const pull of oldest) {
    const other = ahead.find((one) => inTheWay(pull, one))
    const until = new Date(+new Date(pull.conflictsSince ?? now) + TURN_MS)
    if (other && until > now) waits.set(pull, { number: other.number, until })
    else ahead.push(pull)
  }
  return waits
}

/**
 * The same for merges that were asked for: the pull requests whose run stays in
 * the queue with nothing but conflicts, while one that was asked for earlier is
 * on its way. One that stands still holds up nobody. `held`: by a person.
 */
export async function mergesInTurn(
  db: Db,
  repoId: string,
  held: number[],
  now: Date,
): Promise<number[]> {
  const runs = await db.pullRun.findMany({
    where: { repoId, merge: true, activeKey: { not: null } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  })
  if (!runs.slice(1).some(({ state }) => state === "queued")) return []
  const snapshot = await db.pullRequestSnapshot.findUnique({
    where: { repoId },
  })
  const pulls = new Map(
    storedPulls(snapshot?.items).map((pull) => [
      pull.number,
      { ...pull, repoId },
    ]),
  )
  const ahead: Place[] = []
  const waits: number[] = []
  for (const run of runs) {
    const pull = pulls.get(run.prNumber)
    if (!pull) continue
    const failure = untried(run)
    const clash = failure
      ? failure.checks.every(
          ({ name }) => name === PULL_RUN.conflictsWith(run.baseRef),
        )
      : pull.conflicts === true && pull.checks !== "failed"
    if (
      run.state === "queued" &&
      clash &&
      run.toFix === null &&
      run.limitedAt === null &&
      +now - +run.updatedAt < TURN_MS &&
      ahead.some((one) => inTheWay(pull, one))
    ) {
      waits.push(run.prNumber)
      continue
    }
    const moves =
      run.blockedOn === null &&
      run.heldById === null &&
      run.outsideAt === null &&
      run.waitingForIssueId === null &&
      run.limitedAt === null &&
      run.protectedFiles.length === 0 &&
      restsUntil(run, now) === null &&
      !held.includes(run.prNumber)
    if (moves) ahead.push(pull)
  }
  return waits
}
