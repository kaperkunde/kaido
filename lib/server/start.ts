import "server-only"

import { startScheduler } from "@kaperkunde/next-kit/scheduler"
import cron from "node-cron"

import { checkBoot } from "@/lib/core/boot"
import { jobRunStore } from "@/lib/core/job-runs"
import { tickJob } from "@/lib/core/scheduler"
import { needsSetup, setupToken } from "@/lib/core/setup"
import { absolute, paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { env } from "@/lib/env"

export async function start(): Promise<void> {
  const db = getDb()
  await checkBoot(db)

  // Only a token Kaido made up is printed: it is the only way to learn it.
  const unclaimed = await needsSetup(db).catch(() => false)
  if (unclaimed && !env().KAIDO_SETUP_TOKEN) {
    console.log(
      `[setup] Create the first admin at ${absolute(paths.setup())} with the setup token ${setupToken()}`,
    )
  }

  if (env().KAIDO_SCHEDULER !== "off") {
    startScheduler([tickJob(db)], jobRunStore(db), cron)
  }
}
