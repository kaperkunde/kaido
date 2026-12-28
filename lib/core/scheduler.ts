import type { Job } from "@kaperkunde/next-kit/scheduler"

import { tick as fix } from "@/lib/core/fix/tick"
import { tick as forge } from "@/lib/core/forge/tick"
import { tick as main } from "@/lib/core/main/read"
import { tick as model } from "@/lib/core/model/look"
import { tick as notify } from "@/lib/core/notify/tick"
import { tick as outages } from "@/lib/core/outages/raise"
import { tick as opinions } from "@/lib/core/pulls/opinion-tick"
import { tick as pulls } from "@/lib/core/pulls/read"
import { tick as cards } from "@/lib/core/review/card"
import { tick as review } from "@/lib/core/review/tick"
import type { Db } from "@/lib/db"

const AREAS = {
  model,
  review,
  cards,
  fix,
  forge,
  notify,
  pulls,
  opinions,
  main,
  outages,
}
const KEPT_MS = 7 * 24 * 60 * 60 * 1000

/** The one scheduled job: every minute, each area's tick. */
export function tickJob(db: Db): Job {
  return {
    name: "tick",
    cron: "* * * * *",
    runKey: (now) => now.toISOString().slice(0, 16),
    async run(now) {
      await db.jobRun.deleteMany({
        where: {
          name: "tick",
          startedAt: { lt: new Date(now.getTime() - KEPT_MS) },
        },
      })
      const names = Object.keys(AREAS) as (keyof typeof AREAS)[]
      // One area failing must not stop the others.
      const results = await Promise.allSettled(
        names.map((name) => AREAS[name](db, now)),
      )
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
