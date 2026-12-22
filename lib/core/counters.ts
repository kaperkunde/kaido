import type { DbTx } from "@/lib/db"

/**
 * Numbers per organization. The update locks the organization's row until the
 * transaction ends, so call these inside the transaction that uses the number.
 */
export async function nextIssueNumber(
  tx: DbTx,
  orgId: string,
): Promise<number> {
  const row = await tx.organization.update({
    where: { id: orgId },
    data: { issueCounter: { increment: 1 } },
    select: { issueCounter: true },
  })
  return row.issueCounter
}

export async function nextFixRunNumber(
  tx: DbTx,
  orgId: string,
): Promise<number> {
  const row = await tx.organization.update({
    where: { id: orgId },
    data: { fixRunCounter: { increment: 1 } },
    select: { fixRunCounter: true },
  })
  return row.fixRunCounter
}
