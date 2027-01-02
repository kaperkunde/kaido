import { z } from "zod"

import type { ForgeBranchRun } from "@/lib/core/contracts/forge"
import { clean } from "@/lib/core/pulls/snapshot"
import type { Issue, MainBranchCheck } from "@/lib/generated/prisma/client"

/**
 * From runs to the state of each workflow on a main branch. No database here.
 *
 * What counts is the newest run that passed or failed, whatever commit it is
 * on. Cancelled and skipped runs say nothing. One under way leaves the state as
 * it was, also a re-run of the run that decides it.
 */

const run = z.object({
  sha: z.string(),
  title: z.string(),
  pull: z.number().int().nullable(),
  url: z.string().nullable(),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime(),
  /** It failed while its machines were set up, for a reason that passes. */
  setup: z.boolean().optional(),
  /** Run again since, and that was cancelled: the failure still stands. */
  cancelled: z.boolean().optional(),
})

/** Whom the report on such an issue is from, in each app. */
export const MAIN_REPORTER = "kaido:main-branch"

/** A finished run, as stored. Its words are untrusted. */
export type StoredRun = z.output<typeof run>

export const storedRun = (value: unknown): StoredRun | null =>
  run.safeParse(value).data ?? null

/** What a failure in the set-up of its machines says, if it was one. */
export const setupFailure = (
  run: StoredRun | null,
): "fresh" | "cancelled" | null =>
  run?.setup ? (run.cancelled ? "cancelled" : "fresh") : null

/**
 * Whether its issue was closed after this run ended. Then the run says nothing
 * of what closed it: only a newer one does, or the same one run again.
 */
export const endedBefore = (
  { finishedAt }: StoredRun,
  issue: Pick<Issue, "closedAt" | "updatedAt">,
): boolean => new Date(finishedAt) <= (issue.closedAt ?? issue.updatedAt)

export type CheckState = Pick<
  MainBranchCheck,
  "key" | "name" | "workflow" | "state" | "running" | "suiteId"
> & { latest: StoredRun; first: StoredRun | null }

/**
 * A check that nothing says was removed is dropped this long after its last
 * run, once it is on none of the newest commits. A workflow says so itself.
 */
export const QUIET_MS = 14 * 24 * 60 * 60 * 1000
/** Two workflows can have a job of the same name on one commit. */
const TOGETHER_MS = 60_000

const toStored = (from: ForgeBranchRun): StoredRun => ({
  sha: clean(from.sha, 64),
  title: clean(from.title, 200),
  pull: from.pull,
  url: from.url?.startsWith("https://") ? from.url.slice(0, 500) : null,
  startedAt: from.startedAt.toISOString(),
  finishedAt: (from.finishedAt ?? from.startedAt).toISOString(),
})

const time = (run: StoredRun) => Date.parse(run.startedAt)

/** Null: it no longer exists, or never said anything. */
export function nextState(
  before: CheckState | null,
  given: ForgeBranchRun[],
  { missing, now }: { missing: ReadonlySet<string>; now: Date },
): CheckState | null {
  if (given.some((run) => run.gone)) return null
  // Its run was deleted: what is left decides.
  const known =
    before?.suiteId && missing.has(before.suiteId) ? null : (before ?? null)
  const runs = [...given].sort(
    (a, b) => b.startedAt.getTime() - a.startedAt.getTime(),
  )
  const [any] = runs
  if (!any) {
    if (!known) return null
    const quiet = now.getTime() - Date.parse(known.latest.finishedAt)
    return !known.workflow && quiet > QUIET_MS
      ? null
      : { ...known, running: false }
  }
  const named = {
    key: any.key,
    name: clean(any.name, 200) || any.key,
    workflow: any.workflow,
  }
  const done = runs.filter(
    (run) => run.state === "passed" || run.state === "failed",
  )
  let newest = done[0]
  if (newest && !newest.workflow) {
    // Jobs that cannot be told apart: one failure is enough.
    const { sha, startedAt } = newest
    newest =
      done.find(
        (run) =>
          run.state === "failed" &&
          run.sha === sha &&
          startedAt.getTime() - run.startedAt.getTime() < TOGETHER_MS,
      ) ?? newest
  }
  const underWay = (since: number) =>
    runs.some(
      (run) => run.state === "running" && run.startedAt.getTime() >= since,
    )

  const decided = known && known.state !== "running" ? known : null
  if (
    decided &&
    (!newest || newest.startedAt.getTime() < time(decided.latest))
  ) {
    const { cancelled: before, ...latest } = decided.latest
    const own = runs.find((run) => run.suiteId === decided.suiteId)
    const cancelled = own ? own.cancelled : before
    return {
      ...decided,
      ...named,
      running: underWay(time(decided.latest)),
      latest: { ...latest, ...(cancelled && { cancelled }) },
    }
  }
  if (!newest) {
    return underWay(0)
      ? {
          ...named,
          state: "running",
          running: true,
          suiteId: any.suiteId,
          latest: toStored(any),
          first: null,
        }
      : null
  }
  const latest = toStored(newest)
  const shared = {
    ...named,
    running: underWay(newest.startedAt.getTime()),
    suiteId: newest.suiteId,
    latest,
  }
  if (newest.state === "passed") {
    return { ...shared, state: "passing", first: null }
  }
  // Back to the last run that passed, as far as it was read.
  const end = done.findIndex(
    (run) => run.state === "passed" && run.startedAt < newest.startedAt,
  )
  const streak = end < 0 ? done : done.slice(0, end)
  const oldest = toStored(
    streak.filter((run) => run.state === "failed").at(-1) ?? newest,
  )
  const was = decided?.state === "failing" ? decided.first : null
  const passedSince =
    was && end >= 0 && done[end]!.startedAt.getTime() > time(was)
  return {
    ...shared,
    state: "failing",
    first: was && !passedSince && time(was) < time(oldest) ? was : oldest,
  }
}
