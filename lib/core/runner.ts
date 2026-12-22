import { createJobRunner, type JobRunner } from "@kaperkunde/jobs"

import { fixPass } from "@/lib/core/fix/runner"
import { ROUTE_SCOPE, routeIssue } from "@/lib/core/forge/route"
import { kaidoJobs } from "@/lib/core/jobs"
import type { Db } from "@/lib/db"

/**
 * Works the job queue. A job's scope says what it is for: `route:<issue id>`
 * chooses an issue's app, anything else is a repository's fix queue.
 */

type Held = { runner: JobRunner; now: Date }
const held = new WeakMap<Db, Held>()

function heldFor(db: Db): Held {
  const existing = held.get(db)
  if (existing) return existing
  const entry: Held = {
    now: new Date(),
    runner: createJobRunner({
      jobs: kaidoJobs(db),
      handler: async ({ scope }) => ({
        status: "done",
        outcome: scope.startsWith(ROUTE_SCOPE)
          ? await routeIssue(db, scope.slice(ROUTE_SCOPE.length), entry.now)
          : await fixPass(db, scope, entry.now),
      }),
      log: console,
    }),
  }
  held.set(db, entry)
  return entry
}

/** The minute hand: takes back dead jobs, then works every job that is due. */
export async function runJobs(db: Db, now: Date): Promise<void> {
  const entry = heldFor(db)
  entry.now = now
  await entry.runner.tick()
}

/** Starts on what is due without waiting, after a webhook. */
export function kickJobs(db: Db): void {
  const entry = heldFor(db)
  entry.now = new Date()
  entry.runner.kick()
}
