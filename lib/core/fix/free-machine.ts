import { MAX_WAIT_MS } from "@/lib/core/fix/waits"
import type { ForgeCheckRun } from "@/lib/core/contracts/forge"
import type { FixRun, PullRun } from "@/lib/generated/prisma/client"
import { MACHINE } from "@/lib/strings/fix"

import { CI } from "./states"
import { eventAt } from "./store"

/**
 * Checks that are queued behind others for a machine. That says nothing about
 * the change, so the time a check may take does not count meanwhile. A wait
 * like this has a limit of its own, counted over all of it.
 */

/** Then a person is told that no machine picked them up. */
export const MAX_QUEUE_MS = MAX_WAIT_MS

/** Whether one of these checks does not show. */
export const lacks = (runs: ForgeCheckRun[], names: string[]): boolean =>
  names.some((name) => !runs.some((check) => check.name === name))

/**
 * Whether every check that is still to finish is queued. While one that is
 * required does not show, all others count: a job that needs another one shows
 * only when that is done.
 */
export function allQueued(runs: ForgeCheckRun[], required: string[]): boolean {
  const counted =
    required.length > 0 && !lacks(runs, required)
      ? runs.filter((check) => required.includes(check.name))
      : runs
  const open = counted.filter((check) => check.state === "pending")
  return open.length > 0 && open.every((check) => check.queued)
}

/**
 * The time checks take. Each may run for the repository's limit
 * (`Repo.checkMinutes`), from its own start. Where the forge gives no start, and
 * while one that is required does not show, the limit starts again with each
 * check that starts or finishes. Never from before `since`.
 */
export function checkTime(
  runs: ForgeCheckRun[],
  { since, now, limitMs }: { since: Date; now: Date; limitMs: number },
): {
  /** Of those that run, the ones that had their time. */
  late: ForgeCheckRun[]
  /** When one last started or finished. */
  movedAt: Date
} {
  // The forge's clock can be ahead.
  const at = (date?: Date) => (date && date > now ? now : (date ?? null))
  const movedAt = latest(
    since,
    ...runs.flatMap((run) => [at(run.startedAt), at(run.finishedAt)]),
  )
  const late = runs.filter(({ state, queued, stopped, startedAt }) => {
    if (state !== "pending" || queued || stopped) return false
    const from = startedAt ? latest(since, at(startedAt)) : movedAt
    return now.getTime() - from.getTime() > limitMs
  })
  return { late, movedAt }
}

/** At the last look, all that was left to wait for was a free machine. */
export const waitsForMachine = (run: Pick<FixRun, "state" | "ciState">) =>
  run.state === "waiting_ci" && run.ciState === CI.queued

/** Its newest target branch takes a permission that a person has to give. */
export const waitsForPermission = (run: Pick<FixRun, "state" | "ciState">) =>
  run.state === "waiting_ci" && run.ciState === CI.permission

/** It waits for others: a machine, its turn in a batch, or a permission. */
export const holdsNoPlace = (run: Pick<FixRun, "state" | "ciState">) =>
  waitsForMachine(run) ||
  waitsForPermission(run) ||
  (run.state === "waiting_ci" && run.ciState === CI.batch)

/** `waitsForMachine` for a run on a pull request, about the commit it checks. */
export function pullWaitsForMachine(
  run: Pick<PullRun, "state" | "blockedOn" | "awaits" | "headSha">,
): boolean {
  const { head, queued } = Object(run.awaits) as Record<string, unknown>
  return (
    run.state === "checking" &&
    run.blockedOn === null &&
    head === run.headSha &&
    queued === true
  )
}

/** For the screens and agents: since when. */
export const machineView = (run: Pick<FixRun, "timeline" | "updatedAt">) => ({
  since: (eventAt(run, MACHINE.waits) ?? run.updatedAt).toISOString(),
})

/** The latest of these moments. */
export const latest = (first: Date, ...others: (Date | null)[]): Date =>
  others.reduce<Date>((last, at) => (at && at > last ? at : last), first)
