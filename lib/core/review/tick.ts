import { jobRunStore } from "@/lib/core/job-runs"
import type { Db } from "@/lib/db"

import { startReviewRun } from "./run"
import { dueKey } from "./schedule"

/**
 * Once a minute: start the AI issue reviewer where its schedule is due. The
 * run goes on in the background, so the other areas' ticks are not held up.
 */
export async function tick(db: Db, now: Date): Promise<string> {
  const orgs = await db.organization.findMany({
    where: { reviewFrequency: { not: "manual" } },
  })
  const claims = jobRunStore(db)
  let started = 0
  for (const org of orgs) {
    const key = dueKey(org, now)
    if (!key) continue
    const claim = await claims.claim(`review:${org.id}`, key)
    if (!claim) continue
    const run = await startReviewRun(db, {
      orgId: org.id,
      trigger: "schedule",
    })
    if (!run.ok) {
      await claims.finish(claim, run.message)
      continue
    }
    started++
    void run.done
      .then((done) => claims.finish(claim, done.error ?? "done"))
      .catch(() => {})
  }
  return started === 0 ? "idle" : `${started} started`
}
