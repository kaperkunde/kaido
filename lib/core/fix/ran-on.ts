import type { FixerPoll } from "@/lib/core/contracts/fixer"
import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"

import type { Job, Seat } from "./choose"
import { oneLine } from "./cut"

/** A provider's name for a model, as it is stored and shown. */
export const modelOf = (said: string | undefined): string | null =>
  (said && oneLine(said, 100)) || null

/**
 * What a run keeps when a provider did not start its session. `passed`: another
 * one is there that has not failed at it, so this one is passed over and it is
 * no try of the run's own.
 */
export function didNotStart(
  run: { failedFixers: string[] },
  before: { attempts: number },
  { id, others }: Seat,
): {
  passed: boolean
  data: { failedFixers: string[]; attempts?: number }
} {
  const passed = others && !run.failedFixers.includes(id)
  return {
    passed,
    data: {
      failedFixers: [...new Set([...run.failedFixers, id])],
      ...(passed ? { attempts: before.attempts } : {}),
    },
  }
}

/** Where only the session itself says what it runs on. */
export async function noteModel(
  db: Db,
  { fix, pull }: Job,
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
