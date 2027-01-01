import type { Job } from "@kaperkunde/next-kit/scheduler"

import { tick as adminMail } from "@/lib/core/admin-mail/tick"
import { tick as branches } from "@/lib/core/branches/tick"
import { tick as fix } from "@/lib/core/fix/tick"
import { tick as forge } from "@/lib/core/forge/tick"
import { tick as logs } from "@/lib/core/intake/logs"
import { tick as main } from "@/lib/core/main/read"
import { tick as model } from "@/lib/core/model/look"
import { tick as notify } from "@/lib/core/notify/tick"
import { tick as outages } from "@/lib/core/outages/raise"
import { tick as opinions } from "@/lib/core/pulls/opinion-tick"
import { tick as pulls } from "@/lib/core/pulls/read"
import { tick as cards } from "@/lib/core/review/card"
import { tick as review } from "@/lib/core/review/tick"
import type { Db } from "@/lib/db"

type Areas = Record<string, (db: Db, now: Date) => Promise<string>>

/**
 * A job that is still at work misses its next minute, and a pass of the fixer
 * can take many. The reviewer has a job of its own, so that new issues do not
 * wait for that, and so has the mail to admins.
 */
const REVIEWER: Areas = { model, review, cards }
const OTHERS: Areas = {
  fix,
  forge,
  notify,
  pulls,
  opinions,
  main,
  outages,
  logs,
  branches,
}
const ADMINS: Areas = { adminMail }
const KEPT_MS = 7 * 24 * 60 * 60 * 1000

/** The scheduled jobs: every minute, each area's tick. */
export const tickJobs = (db: Db): Job[] => [
  tickJob(db, "tick:reviewer", REVIEWER),
  tickJob(db, "tick", OTHERS),
  tickJob(db, "tick:admins", ADMINS),
]

function tickJob(db: Db, name: string, areas: Areas): Job {
  return {
    name,
    cron: "* * * * *",
    runKey: (now) => now.toISOString().slice(0, 16),
    async run(now) {
      await db.jobRun.deleteMany({
        where: {
          name,
          startedAt: { lt: new Date(now.getTime() - KEPT_MS) },
        },
      })
      // One area failing must not stop the others.
      const results = await Promise.allSettled(
        Object.values(areas).map((tick) => tick(db, now)),
      )
      const names = Object.keys(areas)
      return results
        .map((result, i) => {
          if (result.status === "fulfilled") {
            return `${names[i]}: ${result.value}`
          }
          console.error(`[scheduler] ${names[i]} failed`, result.reason)
          return `${names[i]}: failed`
        })
        .join("; ")
    },
  }
}
