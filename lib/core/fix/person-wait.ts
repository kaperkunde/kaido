import type { Db } from "@/lib/db"
import type { FixRun, Issue } from "@/lib/generated/prisma/client"
import { WAIT } from "@/lib/strings/fix"

import { fixerOf } from "./fixer"
import { waitForIssue } from "./issue-wait"
import { LISTENING } from "./states"

/**
 * A person has the fixer wait for another issue. The run keeps its session, its
 * branch and its pull request, and goes on by itself once that one is over,
 * however it ended: they named it, so there is nothing left to ask.
 */
export async function holdRunFor(
  db: Db,
  run: FixRun,
  issue: Issue,
  now: Date,
  by: string | undefined,
): Promise<boolean> {
  const waiting = await waitForIssue(
    db,
    { ...run, waitedForIssues: run.waitedForIssues },
    issue,
    {
      note: run.abandonNote ?? run.waitNote ?? WAIT.byPerson(by),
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
  if (run.sessionId && LISTENING.includes(run.state)) {
    await (await fixerOf(db, run)).stop(run.sessionId)
  }
  return true
}
