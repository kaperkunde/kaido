import { timelineOf, type TimelineFacts } from "@/lib/core/fix/store"
import type { Db } from "@/lib/db"
import type {
  Prisma,
  PullRun,
  PullRunState,
} from "@/lib/generated/prisma/client"

/** A run in one of these holds a place of its repository, as a fix run does. */
export const PULL_BUSY: PullRunState[] = ["starting", "running", "blocked"]
/** Waits for the forge; holds nothing. */
export const PULL_WAITING: PullRunState[] = ["checking", "merging"]
export const PULL_FINAL: PullRunState[] = [
  "merged",
  "passed",
  "stopped",
  "failed",
  "cancelled",
  "closed",
]
export const PULL_ACTIVE: PullRunState[] = [
  "queued",
  ...PULL_BUSY,
  ...PULL_WAITING,
]

export const isOver = (state: PullRunState) => PULL_FINAL.includes(state)

/** The merge is wanted, but only a person can get it on: `blockedOn` says. */
export const isStuck = (run: Pick<PullRun, "state" | "blockedOn">) =>
  run.state === "checking" && run.blockedOn !== null

/** So does this one, but it goes on by itself once that issue is solved. */
export const waitsForIssue = (
  run: Pick<PullRun, "state" | "blockedOn" | "waitingForIssueId">,
) => isStuck(run) && run.waitingForIssueId !== null

/** Its checks came in late, and another such run goes first (fix/late.ts). */
export function waitsForTurn(
  run: Pick<PullRun, "state" | "blockedOn" | "awaits" | "headSha">,
): boolean {
  const { head, turn } = Object(run.awaits) as Record<string, unknown>
  return isStuck(run) && head === run.headSha && turn === true
}

/**
 * Until when an update has to get older before it merges, as the last look at
 * this commit worked it out. Null: it does not wait for that now.
 */
export function restsUntil(
  run: Pick<PullRun, "state" | "blockedOn" | "awaits" | "headSha">,
  now: Date,
): Date | null {
  const { head, until } = Object(run.awaits) as Record<string, unknown>
  if (run.state !== "checking" || run.blockedOn !== null) return null
  if (head !== run.headSha || typeof until !== "string") return null
  const at = new Date(until)
  return at > now ? at : null
}

/** The checks that a wait like that is about, where only a person can end it. */
export function restsOn(run: Pick<PullRun, "awaits">): string[] {
  const { names } = Object(run.awaits) as Record<string, unknown>
  return Array.isArray(names) ? names.map(String) : []
}

/** Its session waits for checks that fail for a reason outside the code. */
export const waitsOutside = (run: Pick<PullRun, "state" | "outsideAt">) =>
  run.state === "checking" && run.outsideAt !== null

export const activeKey = (repoId: string, prNumber: number) =>
  `${repoId}#${prNumber}`

type Change = Omit<Prisma.PullRunUncheckedUpdateManyInput, "timeline">

/**
 * Changes a run, only if nobody has written to it since it was read, and
 * appends to its timeline. Null when somebody else was first.
 */
export async function movePull(
  db: Db,
  run: PullRun,
  change: Change,
  now: Date,
  event?: string,
  detail?: string,
  facts?: TimelineFacts,
): Promise<PullRun | null> {
  const state = (change.state as PullRunState | undefined) ?? run.state
  const ending = isOver(state) && !isOver(run.state)
  // A wait for an issue ends with whatever happens next.
  const goesOn = state !== run.state || change.blockedOn === null
  const { count } = await db.pullRun.updateMany({
    where: { id: run.id, version: run.version },
    data: {
      ...change,
      ...(goesOn && change.waitingForIssueId === undefined
        ? { waitingForIssueId: null }
        : {}),
      version: run.version + 1,
      updatedAt: now,
      ...(ending ? { activeKey: null, finishedAt: now } : {}),
      ...(event
        ? {
            timeline: [
              ...timelineOf(run),
              {
                at: now.toISOString(),
                event,
                ...(detail ? { detail } : {}),
                ...facts,
              },
            ],
          }
        : {}),
    },
  })
  if (count === 0) return null
  if (isOver(state)) {
    await db.askKey.deleteMany({ where: { pullRunId: run.id } })
  }
  return db.pullRun.findUniqueOrThrow({ where: { id: run.id } })
}
