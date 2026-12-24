import { jobRunStore } from "@/lib/core/job-runs"
import { startPullCare } from "@/lib/core/pulls/care"
import type { Db } from "@/lib/db"

import { arrivalRetry, arrivalRunGoesOn, claimName } from "./progress"
import { startReviewRun } from "./run"
import { dueKey } from "./schedule"
import { issuesToReview } from "./select"

/** Reviews what came in since the last look. False: nothing to do now. */
async function reviewArrivals(
  db: Db,
  orgId: string,
  now: Date,
): Promise<boolean> {
  if ((await issuesToReview(db, orgId, true)).length === 0) return false
  if (await arrivalRetry(db, orgId, now)) return false
  // Refused while another run goes on: a later tick takes what is left.
  return (await startReviewRun(db, { orgId, trigger: "arrival" })).ok
}

/**
 * Once a minute: start the AI issue reviewer where its schedule is due, or
 * where new issues came in and are not to wait for that. The run goes on in the
 * background, so the other areas' ticks are not held up.
 */
export async function tick(db: Db, now: Date): Promise<string> {
  const orgs = await db.organization.findMany({
    where: {
      OR: [{ reviewFrequency: { not: "manual" } }, { reviewOnArrival: true }],
    },
  })
  const claims = jobRunStore(db)
  let started = 0
  for (const org of orgs) {
    const key = dueKey(org, now)
    // One for new issues would make the scheduled run fail, and its claim be
    // used up: it is still due at the next tick.
    const claim =
      key && !(await arrivalRunGoesOn(db, org.id, now))
        ? await claims.claim(claimName(org.id), key)
        : null
    if (!claim) {
      if (org.reviewOnArrival && (await reviewArrivals(db, org.id, now))) {
        started++
      }
      continue
    }
    // The fixer's look at open pull requests goes with the review, and does
    // not depend on it.
    if (org.pullCare) {
      try {
        await startPullCare(db, { orgId: org.id, trigger: "schedule", now })
      } catch (error) {
        console.error(
          "[pulls] care failed",
          error instanceof Error ? error.name : "error",
        )
      }
    }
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
