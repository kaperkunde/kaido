import type { Result } from "@kaperkunde/next-kit"

import { readRecommended } from "@/lib/core/issues/labels"
import { withIssueLock } from "@/lib/core/issues/lock"
import { apply } from "@/lib/core/review/execute"
import { askAboutRest, lastFix } from "@/lib/core/review/try-again"
import type { Db } from "@/lib/db"
import { FINDING } from "@/lib/strings/findings"

import { waitingRun } from "./abandon"
import { questionSettled } from "./comments"
import { fileFinding, issueToWaitFor } from "./findings"
import { waitForIssue } from "./issue-wait"
import { answerHeld } from "./question"
import { restOf } from "./rest"

/**
 * A person files what stayed on a run. If its session said that it cannot go
 * on without it, and still waits for a person, that was the answer: the run
 * waits for the issue as if Kaido had filed it, and asks nothing any more. If
 * its fix is merged and only this was left, the issue is closed as fixed.
 */
export async function fileAndWait(
  db: Db,
  input: Parameters<typeof fileFinding>[1] & { byId: string },
): Promise<
  Result<{
    number: number
    organization: string
    runWaits: boolean
    closed: boolean
  }>
> {
  const filed = await fileFinding(db, input)
  if (!filed.ok) return filed
  const finding = await db.fixerFinding.findUniqueOrThrow({
    where: { id: input.findingId },
    include: { fixRun: { select: { id: true, issueId: true } } },
  })
  const { wait, fixRun } = finding
  if (!wait || !fixRun) {
    const closed = fixRun !== null && (await closeWhereDone(db, fixRun, input))
    return { ...filed, runWaits: false, closed }
  }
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
  return { ...filed, runWaits, closed: false }
}

/** Where the issue only asked about this change. Whether it is closed now. */
async function closeWhereDone(
  db: Db,
  from: { id: string; issueId: string },
  { by, byId, now }: { by: string; byId: string; now: Date },
): Promise<boolean> {
  const { issueId } = from
  return withIssueLock(issueId, async () => {
    const run = await lastFix(db, issueId)
    if (run?.id !== from.id || run.state !== "merged") return false
    const asked = await db.verdict.findFirst({
      where: {
        issueId,
        state: "awaiting_review",
        issue: { status: "waiting_review" },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    })
    const suggested = readRecommended(asked?.recommended)
    if (suggested?.kind !== "close" || suggested.reason !== "fixed")
      return false
    const rest = await restOf(db, run)
    if (rest) {
      if (!rest.open) await askAboutRest(db, run, rest, now)
      return false
    }
    const closed = await apply(
      db,
      {
        issueId,
        decision: { kind: "close", reason: "fixed", reasoning: "" },
        source: "human",
        by: { userId: byId, name: by },
        now,
      },
      {},
    )
    return closed.ok
  })
}
