import type { ForgeCheckRun } from "@/lib/core/contracts/forge"
import type { FixRun, PullRun } from "@/lib/generated/prisma/client"
import { MACHINE } from "@/lib/strings/fix"

import { CI } from "./states"
import { eventAt } from "./store"
import { MAX_WAIT_MS } from "./wait"

/**
 * Checks that are queued behind others for a machine. That says nothing about
 * the change, so the time a check may take does not count meanwhile. A wait
 * like this has a limit of its own, counted over all of it.
 */

/** Then a person is told that no machine picked them up. */
export const MAX_QUEUE_MS = MAX_WAIT_MS

/**
 * Whether every check that is still to finish is queued. One that is required
 * and does not show is not: it may never start.
 */
export function allQueued(runs: ForgeCheckRun[], required: string[]): boolean {
  const counted =
    required.length > 0
      ? runs.filter((check) => required.includes(check.name))
      : runs
  const open = counted.filter((check) => check.state === "pending")
  return (
    open.length > 0 &&
    open.every((check) => check.queued) &&
    required.every((name) => counted.some((check) => check.name === name))
  )
}

/** At the last look, all that was left to wait for was a free machine. */
export const waitsForMachine = (run: Pick<FixRun, "state" | "ciState">) =>
  run.state === "waiting_ci" && run.ciState === CI.queued

/** It waits for others: for a machine, or for its turn in a batch. */
export const holdsNoPlace = (run: Pick<FixRun, "state" | "ciState">) =>
  waitsForMachine(run) ||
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
