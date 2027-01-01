import type { Db } from "@/lib/db"
import type { FixRun, Prisma } from "@/lib/generated/prisma/client"
import type { FixState, FixStep } from "@/lib/generated/prisma/enums"

import { cancelAsks } from "./access-open"
import type { FailedCheck } from "./failures"
import { isFinal } from "./states"

export type TimelineEntry = {
  at: string
  event: string
  detail?: string
} & TimelineFacts

/** A session that ended with no push, no question and no reason. */
export type EndedEmpty = {
  provider: string
  /** As it was called then. */
  name: string
  step: FixStep
  /** Its last words. Untrusted. */
  said: string | null
  /**
   * It did not end by itself: its provider lost it, or it ran too long.
   * `branch`: what it, or one cut short before it, pushed until then.
   */
  cut?: { branch: string | null }
}

/** What a later step reads back (`returns.ts`). The screens do not get it. */
export type TimelineFacts = {
  /** What failed, for the session and to compare with the next failure. */
  failed?: { key: string; checks: FailedCheck[] }
  /** Back for its checks alone: a person still merges it, whatever comes. */
  forPerson?: true
  /** What the session said it did. Untrusted. */
  said?: string
  /** Unverified head seen at the end of a session turn. */
  unsignedSha?: string
  /** A permission Kaido declined by itself: which request, of which kind. */
  declined?: { id: string | null; kind: string }
  /** One that a person is asked about. Untrusted. */
  permission?: { wants: string | null; why: string | null }
  /** An answer that waits until fixing is on again (`answerHeld`). */
  held?: true
  /** What it asked Kaido in a message (`message-call.ts`): which one it was. */
  call?: string
  /** Kaido's own commit without changes, and the one it is on top of. */
  restarted?: { from: string; to: string }
  /** Commits that another run added to a pull request (`pulls/run.ts`). */
  added?: true
  /** The wait ended with this version of a package (`release.ts`). */
  release?: { package: string; version: string }
  /** The wait ended with this issue, as a session names it to wait for it. */
  solved?: string
  /** That one is merged, and open for a step that a person does. */
  step?: true
  /** Checks that a person merges this commit without. */
  without?: { head: string; names: string[] }
  /** With a press of Merge: they said that the fixer works on it first. */
  fix?: true
  /** Where the run and its issue were before this (`pulls/in-main.ts`). */
  was?: { state: FixState; outcome: string | null; issueClosed: boolean }
  /** Its session ended with nothing (`elsewhere.ts`). */
  ended?: EndedEmpty
  /** Tried again: the provider that was named, and those that failed before. */
  again?: { provider: string | null; last: string[] }
}

export function timelineOf(run: Pick<FixRun, "timeline">): TimelineEntry[] {
  return Array.isArray(run.timeline)
    ? (run.timeline as unknown as TimelineEntry[])
    : []
}

/** When the newest entry with this event was written. */
export function eventAt(
  run: Pick<FixRun, "timeline">,
  event: string,
): Date | null {
  const found = timelineOf(run).findLast((entry) => entry.event === event)
  return found ? new Date(found.at) : null
}

type Change = Omit<Prisma.FixRunUncheckedUpdateManyInput, "timeline">

/**
 * Changes a run, only if it is still in the state it was read in, and appends
 * to its timeline. Null when somebody else moved it first (a stop, a merge).
 */
export async function move(
  db: Db,
  run: FixRun,
  change: Change,
  now: Date,
  event?: string,
  detail?: string,
  facts?: TimelineFacts,
): Promise<FixRun | null> {
  const state = (change.state as FixRun["state"] | undefined) ?? run.state
  const { count } = await db.fixRun.updateMany({
    where: { id: run.id, state: run.state },
    data: {
      ...change,
      updatedAt: now,
      ...(isFinal(state) && !isFinal(run.state) ? { finishedAt: now } : {}),
      // However it ended, it waits for nothing any more.
      ...(isFinal(state)
        ? {
            waitingForId: null,
            waitingForIssueId: null,
            waitingForPull: null,
            waitingForTools: false,
            waitingSince: null,
            buildsOnId: null,
            buildsOnSha: null,
            outsideSince: null,
            outsideAt: null,
          }
        : {}),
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
  if (isFinal(state)) {
    const ofRun = { fixRunId: run.id }
    await db.askKey.deleteMany({ where: ofRun })
    await db.toolKey.deleteMany({ where: ofRun })
    await cancelAsks(db, run.id, now)
    // What its tools answered was for its session alone.
    await db.toolCall.updateMany({
      where: { ...ofRun, result: { not: null } },
      data: { result: null },
    })
  }
  return db.fixRun.findUniqueOrThrow({ where: { id: run.id } })
}
