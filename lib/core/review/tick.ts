import { jobRunStore } from "@/lib/core/job-runs"
import { HELD_FOR_ANY } from "@/lib/core/issues/held"
import { modelStop, outOfBudgetUntil } from "@/lib/core/model/state"
import { startPullCare } from "@/lib/core/pulls/care"
import type { Db } from "@/lib/db"
import type { Organization } from "@/lib/generated/prisma/client"

import { lookAtHeldPulls } from "./hold"
import { arrivalRetry, arrivalRunGoesOn, claimName } from "./progress"
import { issuesForRun, startReviewRun } from "./run"
import { dueKey } from "./schedule"

/**
 * Reviews what does not wait for the schedule: what was held for an issue or a
 * pull request that is done by now, and where the switch is on what came in since the last
 * look. False: nothing to do now.
 */
async function reviewArrivals(
  db: Db,
  { id: orgId, reviewOnArrival, triageBy }: Organization,
  now: Date,
): Promise<boolean> {
  const issues = await issuesForRun(db, orgId, "arrival", reviewOnArrival)
  if (issues.length === 0) return false
  if (triageBy === "api" && (await outOfBudgetUntil(db))) return false
  if (await arrivalRetry(db, orgId, now)) return false
  // Refused while another one on arrival goes on: a later tick takes the rest.
  return (await startReviewRun(db, { orgId, trigger: "arrival" })).ok
}

/**
 * Goes on with a run the model cut short, once the model works again: its
 * schedule may be a day away.
 */
async function goOnReviewing(
  db: Db,
  { id: orgId, triageBy }: Organization,
  now: Date,
): Promise<boolean> {
  const last = await db.reviewRun.findFirst({
    where: {
      orgId,
      trigger: { in: ["schedule", "manual"] },
      finishedAt: { not: null },
      // One by sessions says nothing about the model.
      sessions: { none: {} },
    },
    orderBy: { startedAt: "desc" },
    select: { cutOff: true },
  })
  if (!last?.cutOff) return false
  if (triageBy === "api" && (await modelStop(db))) return false
  if (await arrivalRetry(db, orgId, now)) return false
  return (await startReviewRun(db, { orgId, trigger: "schedule" })).ok
}

/**
 * The run a person planned is taken. One of the schedule's own that came due
 * while it waited is done with it, and does not follow a minute later.
 */
async function backToSchedule(db: Db, org: Organization, now: Date) {
  const claims = jobRunStore(db)
  const usual = dueKey({ ...org, reviewNextAt: null }, now)
  const claim = usual && (await claims.claim(claimName(org.id), usual))
  if (claim) await claims.finish(claim, "done by the planned run")
  // Unless a person chose another time just now.
  await db.organization.updateMany({
    where: { id: org.id, reviewNextAt: org.reviewNextAt },
    data: { reviewNextAt: null },
  })
}

/**
 * Once a minute: start the AI issue reviewer where its schedule is due, or
 * where new issues came in, or a wait for another issue ended, and that is not
 * to wait for it. The run goes on in the background, so the other areas' ticks
 * are not held up.
 */
export async function tick(db: Db, now: Date): Promise<string> {
  await lookAtHeldPulls(db, now)
  const orgs = await db.organization.findMany({
    where: {
      OR: [
        { reviewFrequency: { not: "manual" } },
        { reviewOnArrival: true },
        { reviewNextAt: { not: null } },
        { reviewRuns: { some: { cutOff: true } } },
        {
          issues: {
            some: {
              status: "open",
              OR: [
                { answeredAt: { not: null } },
                { verdicts: { some: HELD_FOR_ANY } },
              ],
            },
          },
        },
      ],
    },
  })
  const claims = jobRunStore(db)
  let started = 0
  for (const org of orgs) {
    const key = dueKey(org, now)
    // One for new issues would make the scheduled run fail, and its claim be
    // used up: it is still due at the next tick.
    const due = key && !(await arrivalRunGoesOn(db, org.id, now)) ? key : null
    const claim = due && (await claims.claim(claimName(org.id), due))
    // Also where it was claimed before and that was cut off here.
    if (due && org.reviewNextAt) await backToSchedule(db, org, now)
    if (!claim) {
      if (
        (await goOnReviewing(db, org, now)) ||
        (await reviewArrivals(db, org, now))
      ) {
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
