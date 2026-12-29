import type { Result } from "@kaperkunde/next-kit"

import { withIssueLock } from "@/lib/core/issues/lock"
import type { Db } from "@/lib/db"
import { FINDING } from "@/lib/strings/findings"

import { waitingRun } from "./abandon"
import { questionSettled } from "./comments"
import { fileFinding, issueToWaitFor } from "./findings"
import { waitForIssue } from "./issue-wait"
import { answerHeld } from "./question"

/**
 * A person files what stayed on a run. If its session said that it cannot go
 * on without it, and still waits for a person, that was the answer: the run
 * waits for the issue as if Kaido had filed it, and asks nothing any more.
 */
export async function fileAndWait(
  db: Db,
  input: Parameters<typeof fileFinding>[1],
): Promise<
  Result<{ number: number; organization: string; runWaits: boolean }>
> {
  const filed = await fileFinding(db, input)
  if (!filed.ok) return filed
  const finding = await db.fixerFinding.findUniqueOrThrow({
    where: { id: input.findingId },
    include: { fixRun: { select: { id: true, issueId: true } } },
  })
  const { wait, fixRun } = finding
  if (!wait || !fixRun) return { ...filed, runWaits: false }
  const runWaits = await withIssueLock(fixRun.issueId, async () => {
    const run = await waitingRun(db, fixRun.issueId)
    // Answered otherwise, or decided, since it stopped.
    if (run?.id !== fixRun.id || run.state !== "paused" || answerHeld(run)) {
      return false
    }
    const kept = [{ finding, fresh: false, wait }]
    const found = await issueToWaitFor(db, { fix: run }, kept, input.now)
    if (!found) return false
    const waits = await waitForIssue(
      db,
      run,
      found.issue,
      {
        package: found.package,
        note: run.abandonNote ?? "",
        saidAt: run.abandonSaidAt,
        branch: run.branch,
      },
      input.now,
      FINDING.filedOn(input.by),
    )
    if (waits) await questionSettled(db, run.issueId)
    return waits !== null
  })
  return { ...filed, runWaits }
}
