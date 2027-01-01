import { MAX_WAIT_MS } from "@/lib/core/fix/waits"
import { callWords, passCalls } from "@/lib/core/pcp/calls"
import { OPEN_CALLS } from "@/lib/core/pcp/open"
import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"
import { ACCESS } from "@/lib/strings/access"
import { WAIT } from "@/lib/strings/fix"
import { PCP } from "@/lib/strings/pcp"

import { accessWords, lacksRepo } from "./access"
import { cancelAsks } from "./access-open"
import { oneLine } from "./cut"
import { lastWaitEvent } from "./issue-wait"
import { askingSince } from "./message-turns"
import { archiveSession, settle } from "./settle"
import { move } from "./store"
import { type ToolWait } from "./wait"

/**
 * A run whose session asked for tool calls, a repository or a tool, which a
 * person has to answer. It is `queued` with its session and holds no place. It
 * goes on once all is answered and the calls with a yes were made, and is told
 * what came of each. No session can be given a repository while it runs, so one
 * that was given one and could not clone it goes on in a new session.
 */

const openAsks = async (db: Db, fixRunId: string) =>
  (await db.toolCall.count({
    where: { fixRunId, state: { in: [...OPEN_CALLS] } },
  })) +
  (await db.accessRequest.count({ where: { fixRunId, state: "waiting" } }))

/** Whether only a new session can have what it was given. */
const needsNewSession = async (db: Db, run: FixRun) =>
  run.sessionId !== null && !run.prNumber && (await lacksRepo(db, run.id))

/**
 * False: it asked for nothing since it last went on. `branch` holds what it
 * pushed so far, for a new session if this one is lost.
 */
export async function waitForTools(
  db: Db,
  run: FixRun,
  { note, access }: ToolWait,
  branch: string | null,
  now: Date,
): Promise<boolean> {
  // One that was answered while the turn ended counts too.
  const since = askingSince(run) ?? run.startedAt ?? run.createdAt
  const calls = await db.toolCall.count({
    where: {
      fixRunId: run.id,
      asked: true,
      OR: [{ finishedAt: { gte: since } }, { state: { in: [...OPEN_CALLS] } }],
    },
  })
  const asked = await db.accessRequest.count({
    where: {
      fixRunId: run.id,
      OR: [
        { state: "waiting" },
        { decidedBy: { not: null }, decidedAt: { gte: since } },
      ],
    },
  })
  if (calls + asked === 0 && !(access && (await needsNewSession(db, run)))) {
    return false
  }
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
    calls > 0 ? PCP.waits : ACCESS.waits,
    oneLine(note, 300),
  )
  return true
}

/** What the session is told, if its last wait was for these answers. */
export async function toolWords(db: Db, run: FixRun): Promise<string | null> {
  if (!waitedForTools(run)) return null
  const calls = await db.toolCall.count({
    where: { fixRunId: run.id, asked: true },
  })
  return [
    calls > 0 ? await callWords(db, run) : null,
    await accessWords(db, run.id),
  ]
    .filter(Boolean)
    .join("\n")
}

export const waitedForTools = (run: FixRun): boolean =>
  [PCP.waits, PCP.over, ACCESS.waits, ACCESS.over].includes(
    lastWaitEvent(run) ?? "",
  )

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
      await cancelAsks(db, run.id, now)
    }
    if ((await openAsks(db, run.id)) > 0) continue
    const renew = await needsNewSession(db, run)
    const goesOn = await move(
      db,
      run,
      {
        waitingForTools: false,
        ...(renew ? { sessionId: null, sessionUrl: null, attempts: 0 } : {}),
      },
      now,
      lastWaitEvent(run) === ACCESS.waits ? ACCESS.over : PCP.over,
      renew ? ACCESS.newSession : undefined,
    )
    if (goesOn && renew) await archiveSession(db, run)
  }
}
