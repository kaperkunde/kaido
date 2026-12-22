import { createJobRunner, type JobRunner } from "@kaperkunde/jobs"

import { kaidoJobs } from "@/lib/core/jobs"
import type { Db } from "@/lib/db"

import { advance } from "./machine"
import { wakeRepo } from "./queue"
import { BUSY_STATES, isFinal } from "./states"

/**
 * One job per repository: a pass works the run that holds the repository, or
 * the oldest one waiting. So one repository's runs go one at a time, and
 * several repositories run side by side. The queue is the fixer's alone.
 */

type Held = { runner: JobRunner; now: Date }
const held = new WeakMap<Db, Held>()

async function pass(db: Db, repoId: string, now: Date): Promise<string> {
  const run =
    (await db.fixRun.findFirst({
      where: { repoId, state: { in: BUSY_STATES } },
      orderBy: [{ createdAt: "asc" }, { number: "asc" }],
    })) ??
    (await db.fixRun.findFirst({
      where: { repoId, state: "queued" },
      orderBy: [{ createdAt: "asc" }, { number: "asc" }],
    }))
  if (!run) return "idle"
  await advance(db, run, now)

  const after = await db.fixRun.findUnique({ where: { id: run.id } })
  if (!after) return "gone"
  const freed = isFinal(after.state) || after.state === "pr_open"
  const goOn =
    after.state !== run.state &&
    (after.state === "starting" || after.state === "branch_pushed")
  const next =
    freed &&
    (await db.fixRun.findFirst({ where: { repoId, state: "queued" } })) !== null
  // Anything that waits is looked at again by the next tick.
  if (goOn || next) await wakeRepo(db, repoId, "next step")
  return `run ${run.number}: ${after.state}`
}

function heldFor(db: Db): Held {
  const existing = held.get(db)
  if (existing) return existing
  const entry: Held = {
    now: new Date(),
    runner: createJobRunner({
      jobs: kaidoJobs(db),
      handler: async (job) => ({
        status: "done",
        outcome: await pass(db, job.scope, entry.now),
      }),
      log: console,
    }),
  }
  held.set(db, entry)
  return entry
}

/** Works every job that is due. */
export async function runFixJobs(db: Db, now: Date): Promise<void> {
  const entry = heldFor(db)
  entry.now = now
  await entry.runner.tick()
}
