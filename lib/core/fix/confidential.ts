import type { Db } from "@/lib/db"
import type { FixRun, PullRun } from "@/lib/generated/prisma/client"
import { REPRODUCE } from "@/lib/strings/fix"

import { fixerOf } from "./fixer"
import { NOT_IN_COMMIT } from "./note"
import { settle } from "./settle"
import { LISTENING } from "./states"
import { move } from "./store"

/** What a session is told of an issue that stays with the team. */

/** What is pushed can be read by whoever can read the repository. */
export const CONFIDENTIAL_RULE =
  "- The team keeps this issue confidential, for example because it is about security, and others may read the repository. In all that you push or open there (branch names, commit messages, comments, tests, changelog, pull requests) say in neutral words what the code now does. Do not say that it was a weakness, how to abuse it, or that an issue about it exists. Push a test that shows it only together with the fix, never before."

/** The issue itself is no secret, but its words were not written for everyone. */
export const PRIVATE_WORDS_RULE =
  "- What this task quotes about the issue was written in private, and others may read the repository. Copy none of it into what you push or open there (branch names, commit messages, comments, tests, changelog, pull requests), and name no person, customer or other repository from it. Say in your own words what the code now does."

/** For a session whose task did not say so. */
export const CONFIDENTIAL_WORDS = [
  "The team made this issue confidential after you got your task. These rules hold from now on, ahead of what your task says about commit messages:",
  CONFIDENTIAL_RULE,
  `- The note in your last message is for the team alone. ${NOT_IN_COMMIT}`,
  "- Put commits you have not pushed yet into neutral words first. Leave what is pushed as it is: never force a push.",
  "Then go on with your task.",
].join("\n")

/**
 * Tells a run's session at work, once, that its issue is confidential. Null:
 * it knows, or none is at work; false: it did not take the message, so the
 * run's next pass tries again.
 */
export async function tellConfidential(
  db: Db,
  run: Pick<FixRun, "id" | "sessionId" | "fixerId">,
): Promise<boolean | null> {
  if (!run.sessionId) return null
  const { count } = await db.fixRun.updateMany({
    where: {
      id: run.id,
      sessionId: run.sessionId,
      state: { in: LISTENING },
      toldConfidentialAt: null,
      issue: { confidential: true },
    },
    data: { toldConfidentialAt: new Date() },
  })
  if (count === 0) return null
  const sent = await (
    await fixerOf(db, run)
  ).send(run.sessionId, CONFIDENTIAL_WORDS)
  await db.fixRun.updateMany({
    where: { id: run.id, sessionId: run.sessionId },
    // The time it went in, or later, as for a comment.
    data: { toldConfidentialAt: sent.ok ? new Date() : null },
  })
  return sent.ok
}

/** Whether a pull request is that of a confidential issue's fix. */
export async function confidentialPull(
  db: Db,
  { repoId, prNumber }: Pick<PullRun, "repoId" | "prNumber">,
): Promise<boolean> {
  const where = { repoId, prNumber, issue: { confidential: true } }
  return (await db.fixRun.count({ where })) > 0
}

/** The same for a session on such a pull request. */
export async function tellPullConfidential(
  db: Db,
  run: Pick<PullRun, "id" | "sessionId" | "fixerId" | "repoId" | "prNumber">,
): Promise<void> {
  if (!run.sessionId || !(await confidentialPull(db, run))) return
  const { count } = await db.pullRun.updateMany({
    where: {
      id: run.id,
      sessionId: run.sessionId,
      state: { in: ["running", "blocked"] },
      toldConfidentialAt: null,
    },
    data: { toldConfidentialAt: new Date() },
  })
  if (count === 0) return
  const sent = await (
    await fixerOf(db, run)
  ).send(run.sessionId, CONFIDENTIAL_WORDS)
  await db.pullRun.updateMany({
    where: { id: run.id, sessionId: run.sessionId },
    data: { toldConfidentialAt: sent.ok ? new Date() : null },
  })
}

/**
 * A run that was to push a failing test first, and whose issue is confidential
 * now: that session stops. A new one fixes it at once, or the run is over
 * where only the test was asked for.
 */
export async function endReproducing(
  db: Db,
  run: FixRun,
  now: Date,
): Promise<void> {
  const ended = await move(
    db,
    run,
    run.reproduceOnly
      ? {
          state: "cancelled",
          outcome: REPRODUCE.confidentialSince,
          blockedOn: null,
        }
      : {
          state: run.state === "queued" ? "queued" : "starting",
          step: "fix",
          testTaskText: run.taskText,
          taskText: null,
          attempts: 0,
          sessionId: null,
          sessionUrl: null,
          summary: null,
          heardAt: null,
          limitedAt: null,
          blockedOn: null,
          error: null,
        },
    now,
    REPRODUCE.confidentialSince,
    REPRODUCE.notAlone,
  )
  if (!ended) return
  if (run.sessionId) {
    await (await fixerOf(db, run)).stop(run.sessionId)
    await (await fixerOf(db, run)).archive(run.sessionId)
  }
  if (run.reproduceOnly) await settle(db, ended)
}
