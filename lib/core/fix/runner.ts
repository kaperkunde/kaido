import type { Db } from "@/lib/db"

import { advance } from "./machine"
import { wakeRepo } from "./queue"
import { BUSY_STATES, isFinal } from "./states"

/**
 * One job per repository: a pass works the run that holds the repository, or
 * the oldest one waiting. So one repository's runs go one at a time, and
 * several repositories run side by side.
 */

export async function fixPass(
  db: Db,
  repoId: string,
  now: Date,
): Promise<string> {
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
