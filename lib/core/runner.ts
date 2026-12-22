import { createJobRunner, type JobRunner } from "@kaperkunde/jobs"

import { fixPass } from "@/lib/core/fix/runner"
import { IMPORT_SCOPE, importRepo } from "@/lib/core/forge/import"
import { ROUTE_SCOPE, routeIssue } from "@/lib/core/forge/route"
import { kaidoJobs } from "@/lib/core/jobs"
import type { Db } from "@/lib/db"

/**
 * Works the job queue. A job's scope says what it is for: `route:<issue id>`
 * chooses an issue's app, `import:<repository id>` pulls in its open issues,
 * anything else is a repository's fix queue.
 */

type Held = { runner: JobRunner; now: Date }
const held = new WeakMap<Db, Held>()

function work(db: Db, scope: string, now: Date): Promise<string> {
  if (scope.startsWith(ROUTE_SCOPE)) {
    return routeIssue(db, scope.slice(ROUTE_SCOPE.length), now)
  }
  if (scope.startsWith(IMPORT_SCOPE)) {
    return importRepo(db, scope.slice(IMPORT_SCOPE.length), now)
  }
  return fixPass(db, scope, now)
}

function heldFor(db: Db): Held {
  const existing = held.get(db)
  if (existing) return existing
  const entry: Held = {
    now: new Date(),
    runner: createJobRunner({
      jobs: kaidoJobs(db),
      handler: async ({ scope }) => ({
        status: "done",
        outcome: await work(db, scope, entry.now),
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
  // Its other workers may still be at it.
  while (entry.runner.busy() > 0) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/** Starts on what is due without waiting, after a webhook. */
export function kickJobs(db: Db): void {
  const entry = heldFor(db)
  entry.now = new Date()
  entry.runner.kick()
}
