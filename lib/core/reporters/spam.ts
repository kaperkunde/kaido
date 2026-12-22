import type { Db } from "@/lib/db"

import { SPAM_VERDICTS } from "./flood"

/** A spam verdict counts against whoever reported it. */
export async function recordSpam(db: Db, reporterId: string): Promise<void> {
  await db.reporter.update({
    where: { id: reporterId },
    data: { spamCount: { increment: 1 } },
  })
  await db.reporter.updateMany({
    where: {
      id: reporterId,
      spamCount: { gte: SPAM_VERDICTS },
      flaggedAt: null,
    },
    data: { flaggedAt: new Date(), flagReason: "spam" },
  })
}
