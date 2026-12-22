import type { Db } from "@/lib/db"

/** A spam verdict counts against whoever reported it. */
export async function recordSpam(db: Db, reporterId: string): Promise<void> {
  // TODO(seam:intake): flag at the limit.
  await db.reporter.update({
    where: { id: reporterId },
    data: { spamCount: { increment: 1 } },
  })
}
