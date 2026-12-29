import { MAX_WAIT_MS } from "@/lib/core/fix/waits"
import { callWords, passCalls } from "@/lib/core/pcp/calls"
import { cancelCalls, OPEN_CALLS } from "@/lib/core/pcp/open"
import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"
import { WAIT } from "@/lib/strings/fix"
import { PCP } from "@/lib/strings/pcp"

import { oneLine } from "./cut"
import { lastWaitEvent } from "./issue-wait"
import { settle } from "./settle"
import { move } from "./store"
import { type ToolWait } from "./wait"

/**
 * A run whose session asked for tool calls that a person has to answer. It is
 * `queued` with its session and holds no place. It goes on once all of them are
 * answered and those with a yes were made, and is told what came of each.
 */

const openCalls = (db: Db, fixRunId: string) =>
  db.toolCall.count({ where: { fixRunId, state: { in: [...OPEN_CALLS] } } })

/**
 * False: it asked for nothing since it last went on. `branch` holds what it
 * pushed so far, for a new session if this one is lost.
 */
export async function waitForTools(
  db: Db,
  run: FixRun,
  { note }: ToolWait,
  branch: string | null,
  now: Date,
): Promise<boolean> {
  // One that was answered while the turn ended counts too.
  const answered = await db.toolCall.count({
    where: {
      fixRunId: run.id,
      asked: true,
      finishedAt: { gte: run.startedAt ?? run.createdAt },
    },
  })
  if (answered === 0 && (await openCalls(db, run.id)) === 0) return false
  await move(
    db,
    run,
    {
      state: "queued",
      waitingForTools: true,
      // No wait for another fix: `afterWait` finds nothing to look at.
      waitUntil: null,
      waitNote: note,
      waitingSince: now,
      branch,
      blockedOn: null,
      error: null,
    },
    now,
    PCP.waits,
    oneLine(note, 300),
  )
  return true
}

/** What the session is told, if its last wait was for tools. */
export const toolWords = async (db: Db, run: FixRun): Promise<string | null> =>
  waitedForTools(run) ? callWords(db, run) : null

export const waitedForTools = (run: FixRun): boolean =>
  [PCP.waits, PCP.over].includes(lastWaitEvent(run) ?? "")

/** Makes the calls that were allowed, and ends the waits that are over. */
export async function endToolWaits(
  db: Db,
  repoId: string,
  now: Date,
): Promise<void> {
  await passCalls(db, repoId, now)
  const runs = await db.fixRun.findMany({
    where: { repoId, state: "queued", waitingForTools: true },
    orderBy: [{ createdAt: "asc" }, { number: "asc" }],
    include: { issue: { select: { status: true } } },
  })
  for (const { issue, ...run } of runs) {
    // One with a pull request goes on: `resume` leaves that to a person.
    if (issue.status === "closed" && !run.prNumber) {
      const ended = await move(
        db,
        run,
        { state: "cancelled", outcome: WAIT.issueClosed },
        now,
        "Cancelled",
        WAIT.issueClosed,
      )
      if (ended) await settle(db, ended)
      continue
    }
    const waited = +now - +(run.waitingSince ?? now)
    if (issue.status === "closed" || waited >= MAX_WAIT_MS) {
      await cancelCalls(db, { fixRunId: run.id }, now)
    }
    if ((await openCalls(db, run.id)) > 0) continue
    await move(db, run, { waitingForTools: false }, now, PCP.over)
  }
}
