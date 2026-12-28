import { stuckOf } from "@/lib/core/pulls/block"
import { isStuck, PULL_ACTIVE, waitsOutside } from "@/lib/core/pulls/store"
import type { Db } from "@/lib/db"
import type { FixRun, PullRun } from "@/lib/generated/prisma/client"
import { MACHINE, PERMISSION } from "@/lib/strings/fix"
import { PULL_RUN } from "@/lib/strings/pulls"

import { latest } from "./free-machine"
import { BUSY_STATES, NOT_WAITING } from "./states"
import { eventAt } from "./store"

/**
 * Runs whose checks came in after a person got them for the time that took.
 * They were tested on what was there then, so without batches one goes on at a
 * time for each branch, tested anew where that branch has moved.
 */

/** The timeline event of a session that waits for a person in there. */
export const BLOCKED = "Waiting for you"

/** How often a late run is tested anew because its branch moved. */
export const UPDATES_MAX = 3
/** A late run that waits for a person this long lets the next one go. */
const ASIDE_AFTER_MS = 60 * 60_000

/** Its checks came in late: they can be from long before what is there now. */
export const isLate = (run: Pick<FixRun, "timeline">) =>
  eventAt(run, MACHINE.again) !== null

/** As `isLate`. A new press is about what is there then. */
export function isLatePull(run: Pick<PullRun, "timeline">): boolean {
  const again = eventAt(run, MACHINE.again)
  const asked = eventAt(run, PULL_RUN.asked)
  return again !== null && (asked === null || again > asked)
}

/** Its session has waited for a person for a while. */
const stepsAside = (
  run: Pick<FixRun | PullRun, "state" | "createdAt" | "timeline">,
  now: Date,
) =>
  run.state === "blocked" &&
  now.getTime() -
    latest(
      run.createdAt,
      eventAt(run, BLOCKED),
      eventAt(run, PERMISSION.asks),
    ).getTime() >=
    ASIDE_AFTER_MS

/**
 * Whether a late run is under way into this branch, so that the next one waits
 * for its turn. One that is stuck on a person holds up nobody, unless it waits
 * for the permission to bring that branch in: the next would need it too, and a
 * person is asked once.
 */
export async function lateUnderWay(
  db: Db,
  { repoId, branch }: { repoId: string; branch: string },
  now: Date,
): Promise<boolean> {
  const [fixes, pulls] = await Promise.all([
    db.fixRun.findMany({
      where: {
        repoId,
        targetBranch: branch,
        state: { in: ["queued", ...BUSY_STATES] },
        ...NOT_WAITING,
      },
    }),
    db.pullRun.findMany({
      where: { repoId, baseRef: branch, state: { in: PULL_ACTIVE } },
    }),
  ])
  return (
    fixes.some((run) => isLate(run) && !stepsAside(run, now)) ||
    pulls.some(
      (run) =>
        isLatePull(run) &&
        (!isStuck(run) || stuckOf(run)?.update) &&
        !waitsOutside(run) &&
        !stepsAside(run, now),
    )
  )
}
