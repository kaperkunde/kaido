import type { Db } from "@/lib/db"
import type { WaitTarget } from "@/lib/core/review/hold"
import type { FixRun } from "@/lib/generated/prisma/client"
import { WAIT } from "@/lib/strings/fix"

import { waitForIssue } from "./issue-wait"
import { noteWorks, stopSession } from "./left-session"
import { waitForPull } from "./pull-wait"
import { LISTENING } from "./states"

/**
 * A person has the fixer wait for another issue, or for a pull request of the
 * repository it works in. The run keeps its session, its branch and its pull
 * request, and goes on by itself once that one is over, however it ended: they
 * named it, so there is nothing left to ask.
 */
export async function holdRunFor(
  db: Db,
  run: FixRun,
  { issue, pull }: WaitTarget,
  now: Date,
  by: string | undefined,
): Promise<boolean> {
  const note = run.abandonNote ?? run.waitNote ?? WAIT.byPerson(by)
  const stop = async () => {
    if (run.sessionId && LISTENING.includes(run.state)) {
      if (await stopSession(db, run)) await noteWorks(db, run, now)
    }
  }
  if (pull) {
    const before = run.waitedForPulls.filter((one) => one !== pull.number)
    // How often a session may wait is no limit for a person.
    await waitForPull(
      db,
      { ...run, waitedForPulls: [] },
      { pull: pull.number, until: "settled", note },
      now,
    )
    const { count } = await db.fixRun.updateMany({
      where: { id: run.id, state: "queued", waitingForPull: pull.number },
      data: {
        waitingForIssueId: null,
        waitingForTools: false,
        waitedForPulls: [...before, pull.number],
        abandonReason: null,
        outcome: null,
        finishedAt: null,
      },
    })
    if (count === 0) return false
    await stop()
    return true
  }
  const waiting = await waitForIssue(
    db,
    { ...run, waitedForIssues: run.waitedForIssues },
    issue,
    {
      note,
      saidAt: run.abandonSaidAt,
      branch: run.branch,
    },
    now,
    WAIT.byPerson(by),
  )
  if (!waiting) return false
  await db.fixRun.update({
    where: { id: run.id },
    data: {
      waitingForId: null,
      waitingForPull: null,
      waitingForTools: false,
      waitedForIssues: [...new Set([...run.waitedForIssues, issue.id])],
    },
  })
  await stop()
  return true
}
