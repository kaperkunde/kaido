import type { DbTx } from "@/lib/db"
import type { Reporter } from "@/lib/generated/prisma/client"

/** When a reporter is flagged. A flag does not block; an admin does that. */
export const FLOOD_COPIES_PER_DAY = 100
export const SPAM_VERDICTS = 20

export const utcDay = (date: Date) => date.toISOString().slice(0, 10)

/** Collapsed copies on the day of `now`. */
export function collapsedToday(
  reporter: Pick<Reporter, "collapsedCount" | "collapsedDay">,
  now: Date,
): number {
  return reporter.collapsedDay === utcDay(now) ? reporter.collapsedCount : 0
}

/**
 * Counts a report that was folded into an existing issue. The limit counts
 * the copies of one day including the one that opened the issue.
 */
export async function countCollapsed(
  tx: DbTx,
  reporter: Reporter,
  now: Date,
): Promise<void> {
  const count = collapsedToday(reporter, now) + 1
  const flag = !reporter.flaggedAt && count + 1 >= FLOOD_COPIES_PER_DAY
  await tx.reporter.update({
    where: { id: reporter.id },
    data: {
      collapsedCount: count,
      collapsedDay: utcDay(now),
      ...(flag ? { flaggedAt: now, flagReason: "flood" } : {}),
    },
  })
}
