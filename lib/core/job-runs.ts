import type { JobRunStore } from "@kaperkunde/next-kit/scheduler"
import { isUniqueViolation } from "@kaperkunde/next-kit/prisma"

import type { Db } from "@/lib/db"

/** Scheduler claims: one run per name and key, however many containers. */
export function jobRunStore(db: Db): JobRunStore {
  return {
    async claim(name, runKey) {
      try {
        const run = await db.jobRun.create({ data: { name, runKey } })
        return run.id
      } catch (error) {
        if (isUniqueViolation(error)) return null
        throw error
      }
    },
    async finish(id, outcome) {
      await db.jobRun.update({
        where: { id },
        data: { outcome, finishedAt: new Date() },
      })
    },
  }
}
