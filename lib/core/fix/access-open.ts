import { cancelCalls } from "@/lib/core/pcp/open"
import type { DbTx } from "@/lib/db"
import type { FixRun, Prisma } from "@/lib/generated/prisma/client"

/**
 * What a run asked for and has no answer to. Apart from the rest, which reaches
 * outside: what moves a run (`store.ts`) is in the browser's bundle too.
 */

/** The run as it is, and it stays so until the transaction ends. */
export async function heldRun(
  tx: Prisma.TransactionClient,
  id: string,
): Promise<FixRun> {
  await tx.$queryRaw`SELECT "id" FROM "FixRun" WHERE "id" = ${id} FOR UPDATE`
  return tx.fixRun.findUniqueOrThrow({ where: { id } })
}

/** Nobody is asked any more. What was granted stays. */
export const cancelAccess = (db: DbTx, fixRunId: string, now: Date) =>
  db.accessRequest.updateMany({
    where: { fixRunId, state: "waiting" },
    data: { state: "cancelled", decidedAt: now },
  })

/** A run goes on, or ends, without the answers it waits for. */
export async function cancelAsks(db: DbTx, fixRunId: string, now: Date) {
  await cancelCalls(db, { fixRunId }, now)
  await cancelAccess(db, fixRunId, now)
}
