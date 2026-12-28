import type { DbTx } from "@/lib/db"
import type { Prisma } from "@/lib/generated/prisma/client"

/**
 * Tool calls that are not over. Apart from the rest, which reaches outside:
 * what moves a run (`fix/store.ts`) is in the browser's bundle too.
 */

/** Calls that something can still come of. */
export const OPEN_CALLS = ["waiting", "approved", "running", "at_pcp"] as const

/**
 * Nothing is to come of these calls any more. One that runs is left: PCP has
 * it. Those that PCP asks its owner about are withdrawn there by the next tick
 * (`withdrawCancelled`).
 */
export const cancelCalls = (
  db: DbTx,
  where: Prisma.ToolCallWhereInput,
  now: Date,
) =>
  db.toolCall.updateMany({
    where: { ...where, state: { in: ["waiting", "approved", "at_pcp"] } },
    data: { state: "cancelled", finishedAt: now },
  })
