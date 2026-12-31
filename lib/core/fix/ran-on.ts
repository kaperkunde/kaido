import type { FixerPoll } from "@/lib/core/contracts/fixer"
import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"

import type { Job, Seat } from "./choose"
import { oneLine } from "./cut"

/** A session is tried twice. */
export const MAX_ATTEMPTS = 2

type Tries = { attempts: number; failedFixers: string[] }

/**
 * The providers that get no more tries at a session they did not start: the
 * run's own are used up, and only one that has not failed at it can take it.
 */
export const givenUpOn = (run: Tries): string[] =>
  run.attempts >= MAX_ATTEMPTS ? run.failedFixers : []

/** No provider is left to try: each that was given up on leaves one more. */
export const outOfTries = (run: Tries): boolean =>
  run.attempts >= MAX_ATTEMPTS + givenUpOn(run).length

/** A provider's name for a model, as it is stored and shown. */
export const modelOf = (said: string | undefined): string | null =>
  (said && oneLine(said, 100)) || null

/**
 * What a run keeps when a provider did not start its session. `passed`: another
 * one is there that has not failed at it, so this one is passed over and it is
 * no try of the run's own. `waits`: the tries are used up, but another one that
 * may have it is only out of usage, so the run is queued until that one can.
 */
export function didNotStart(
  run: Tries,
  before: { attempts: number },
  { id, others, full }: Seat,
): {
  passed: boolean
  waits: boolean
  data: { failedFixers: string[]; attempts?: number }
} {
  const passed = others && !run.failedFixers.includes(id)
  return {
    passed,
    waits: !passed && full && run.attempts >= MAX_ATTEMPTS,
    data: {
      failedFixers: [...new Set([...run.failedFixers, id])],
      ...(passed ? { attempts: before.attempts } : {}),
    },
  }
}

/** Where only the session itself says what it runs on. */
export async function noteModel(
  db: Db,
  { fix, pull }: Exclude<Job, { triage: object }>,
  poll: Pick<FixerPoll, "model">,
): Promise<void> {
  const fixerModel = modelOf(poll.model)
  const run = fix ?? pull
  if (!fixerModel || fixerModel === run.fixerModel) return
  const only = { where: { id: run.id }, data: { fixerModel } }
  if (fix) await db.fixRun.updateMany(only)
  else await db.pullRun.updateMany(only)
}

export const ranOnView = (
  run: Pick<FixRun, "fixerName" | "fixerModel" | "fixerWhy">,
) =>
  run.fixerName === null
    ? null
    : { provider: run.fixerName, model: run.fixerModel, why: run.fixerWhy }
