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

/**
 * Requests for tools that name this app are over, also for the other apps in
 * them: a yes is for all of a request or for nothing.
 */
export const endToolProposals = (
  db: DbTx,
  { id, orgId }: { id: string; orgId: string },
) =>
  db.toolProposal.deleteMany({
    where: { orgId, apps: { array_contains: [{ appId: id }] } },
  })

/**
 * Tools that runs asked for or were allowed can no longer be had. `tool`: only
 * that one.
 */
export const dropToolAccess = (
  db: DbTx,
  fixRun: Prisma.FixRunWhereInput,
  now: Date,
  tool?: string,
) =>
  db.accessRequest.updateMany({
    where: {
      kind: "tool",
      state: { in: ["waiting", "granted"] },
      fixRun,
      ...(tool === undefined ? {} : { name: tool }),
    },
    data: { state: "cancelled", decidedAt: now },
  })
