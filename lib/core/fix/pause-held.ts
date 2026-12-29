import { takeOutOfLine } from "@/lib/core/batches/control"
import { movePull, PULL_BUSY } from "@/lib/core/pulls/store"
import type { Db } from "@/lib/db"
import { HOLD_WORDS } from "@/lib/strings/state"
import type { Result } from "@kaperkunde/next-kit"
import { ok } from "@kaperkunde/next-kit"

import { fixerOf } from "./fixer"
import { wakeRepo } from "./queue"
import { LISTENING } from "./states"
import { move } from "./store"

/**
 * What a person's Hold does to the fixer (`issues/hold.ts`). A session at work
 * stops, and its run waits in the queue with it, so that Resume goes on where
 * it was. All that moves runs along leaves those of what is held alone
 * (`runner.ts`, `machine.ts`, `pulls/run.ts`).
 */

/** The pull requests of a repository that nothing may work on. */
export async function heldPulls(db: Db, repoId: string): Promise<number[]> {
  const [own, ofIssues] = await Promise.all([
    db.pullHold.findMany({ where: { repoId }, select: { prNumber: true } }),
    db.fixRun.findMany({
      where: { repoId, prNumber: { not: null }, issue: HELD },
      select: { prNumber: true },
    }),
  ])
  return [...own, ...ofIssues].flatMap(({ prNumber }) => prNumber ?? [])
}

/** The `where` for an issue that a person holds. */
export const HELD = {
  heldAt: { not: null },
  status: { not: "closed" },
} as const

export const isHeld = async (db: Db, issueId: string): Promise<boolean> =>
  (await db.issue.count({ where: { id: issueId, ...HELD } })) > 0

export async function pullIsHeld(
  db: Db,
  { repoId, prNumber }: { repoId: string; prNumber: number },
): Promise<boolean> {
  return (await heldPulls(db, repoId)).includes(prNumber)
}

/**
 * Stops what works on a pull request. It starts again after Resume. One in the
 * queue can be about to start: writing to it makes that fail.
 */
export async function pausePull(
  db: Db,
  { repoId, prNumber }: { repoId: string; prNumber: number },
  by: string,
  now: Date,
): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const run = await db.pullRun.findFirst({
      where: { repoId, prNumber, state: { in: ["queued", ...PULL_BUSY] } },
    })
    if (!run) return
    if (run.state === "queued") {
      if (await movePull(db, run, {}, now)) return
      continue
    }
    const paused = await movePull(
      db,
      run,
      {
        state: "queued",
        attempts: Math.max(0, run.attempts - 1),
        sessionId: null,
        sessionUrl: null,
        blockedOn: null,
      },
      now,
      HOLD_WORDS.run,
      `by ${by}`,
    )
    if (!paused) continue
    if (run.sessionId) {
      await (await fixerOf(db, run)).stop(run.sessionId)
      await (await fixerOf(db, run)).archive(run.sessionId)
    }
    await wakeRepo(db, repoId, "pull request on hold")
    return
  }
}

/**
 * Refused only where a batch is merging it this moment. One in the queue that
 * is about to start looks for the hold itself (`machine.ts`).
 */
export async function pauseRuns(
  db: Db,
  issueId: string,
  by: string,
  now: Date,
): Promise<Result> {
  const runs = await db.fixRun.findMany({
    where: {
      issueId,
      state: {
        in: [...LISTENING, "starting", "waiting_ci", "pr_for_human", "pr_open"],
      },
    },
  })
  for (const run of runs) {
    const { prNumber, repoId } = run
    if (prNumber !== null) {
      const out = await takeOutOfLine(db, { repoId, number: prNumber, by, now })
      if (!out.ok) return out
    }
  }
  for (const run of runs) {
    if (run.prNumber !== null) {
      await pausePull(
        db,
        { repoId: run.repoId, prNumber: run.prNumber },
        by,
        now,
      )
    }
    if (run.state !== "starting" && !LISTENING.includes(run.state)) continue
    const paused = await move(
      db,
      run,
      { state: "queued", blockedOn: null, error: null },
      now,
      HOLD_WORDS.run,
      `by ${by}`,
    )
    if (paused?.sessionId)
      await (await fixerOf(db, paused)).stop(paused.sessionId)
    await wakeRepo(db, run.repoId, "issue on hold")
  }
  return ok()
}
