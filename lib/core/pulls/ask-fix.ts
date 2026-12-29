import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { takeOutOfLine } from "@/lib/core/batches/control"
import { fixerOf } from "@/lib/core/fix/fixer"
import { pullIsHeld } from "@/lib/core/fix/pause-held"
import { wakeRepo } from "@/lib/core/fix/queue"
import type { Db } from "@/lib/db"
import type { PullRun } from "@/lib/generated/prisma/client"
import { CHAT } from "@/lib/strings/chat"
import { MERGE, PULL_RUN } from "@/lib/strings/pulls"
import { STATE_ERRORS } from "@/lib/strings/state"

import { fixClaim } from "./claims"
import { startOver } from "./failures"
import { look } from "./look"
import { FROM_THE_START } from "./restart"
import { activeKey, movePull, PULL_BUSY } from "./store"
import { tellUnheard } from "./unheard"

type Ask = {
  orgId: string
  repoId: string
  number: number
  text: string
  /** The chat's message with these words. Null: a press of Fix. */
  messageId: string | null
  by: string
  now: Date
}

/**
 * A person asks for a change of a pull request that is no issue's, in the chat
 * or with Fix where nothing is red.
 * Its session at work gets the words; else the fixer takes it up with them, also
 * where a run waits for checks or for a person. It begins no merge, and one that
 * was asked for before waits until this is done.
 */
export async function fixPull(
  db: Db,
  input: Ask,
): Promise<Result<{ sent: boolean }>> {
  const { orgId, repoId, number, text, messageId, by, now } = input
  const repo = await db.repo.findFirst({
    where: { id: repoId, orgId },
    include: { connection: { select: { provider: true } } },
  })
  if (!repo) return fail("NOT_FOUND", MERGE.noRepo)
  if (repo.connection.provider !== "github") {
    return fail("INVALID", MERGE.github)
  }
  if (await pullIsHeld(db, { repoId, prNumber: number }))
    return fail("CONFLICT", STATE_ERRORS.pullHeld)
  const key = activeKey(repoId, number)
  const running = await db.pullRun.findUnique({ where: { activeKey: key } })
  if (running && PULL_BUSY.includes(running.state)) {
    // A press says nothing that a session at work does not know.
    return messageId ? tell(db, running, messageId, now) : ok({ sent: false })
  }
  // A press has no words to do before the merge.
  if (running?.state === "merging" || (running?.merge && !messageId))
    return fail("CONFLICT", CHAT.merging)
  if (!repo.fixingEnabled)
    return fail("CONFLICT", MERGE.fixingOff(repo.fullName))
  const seen = await look(db, { repoId, prNumber: number })
  if (!seen.ok) return seen
  const { pr, sha } = seen
  if (pr.merged) return fail("CONFLICT", MERGE.merged)
  if (pr.state === "closed") return fail("CONFLICT", PULL_RUN.closed)
  if (pr.draft) return fail("CONFLICT", MERGE.draft)
  if (!pr.ownBranch || !sha) return fail("CONFLICT", PULL_RUN.fork)
  const claimed = await fixClaim(db, repoId, { number, head: pr.head })
  if (claimed) return fail("CONFLICT", PULL_RUN.claimed(claimed.number))
  if (running) {
    const fits = running.headSha === sha && running.baseRef === pr.base
    if (fits) return takeUp(db, running, input)
    // It was for another change: a new one takes its place.
    const over = await movePull(
      db,
      running,
      { state: "cancelled", outcome: PULL_RUN.pushed, blockedOn: null },
      now,
      PULL_RUN.state.cancelled,
    )
    if (!over) return fail("CONFLICT", MERGE.again)
    if (over.sessionId) await (await fixerOf(db, over)).archive(over.sessionId)
  }
  await db.$transaction(async (tx) => {
    await tx.pullRun.createMany({
      // Sent twice at once: one run, which reads both.
      skipDuplicates: true,
      data: {
        orgId,
        repoId,
        prNumber: number,
        activeKey: key,
        title: pr.title.slice(0, 300),
        headRef: pr.head,
        baseRef: pr.base,
        trigger: "button",
        askedBy: by,
        toFix: text.slice(0, 1000),
        fresh: true,
        conflicted: pr.mergeable === false,
        startSha: sha,
        headSha: sha,
        createdAt: now,
        updatedAt: now,
        timeline: [
          {
            at: now.toISOString(),
            event: "Queued",
            detail: PULL_RUN.by(by, false),
          },
        ],
      },
    })
    const run = await tx.pullRun.findUniqueOrThrow({
      where: { activeKey: key },
    })
    if (messageId)
      await tx.message.update({
        where: { id: messageId },
        data: { pullRunId: run.id },
      })
  })
  await wakeRepo(db, repoId, "asked in the chat")
  return ok({ sent: false })
}

/** To its session, now or in a later pass. */
async function tell(
  db: Db,
  run: PullRun,
  messageId: string,
  now: Date,
): Promise<Result<{ sent: boolean }>> {
  await db.message.update({
    where: { id: messageId },
    data: { pullRunId: run.id },
  })
  const sent = run.state === "starting" ? null : await tellUnheard(db, run, now)
  return ok({ sent: sent === true })
}

/** One without a session at work gets a new one, with these words. */
async function takeUp(
  db: Db,
  run: PullRun,
  { repoId, text, messageId, by, now }: Ask,
): Promise<Result<{ sent: boolean }>> {
  const belongsTo = async (pullRunId: string | null) => {
    if (!messageId) return
    await db.message.update({ where: { id: messageId }, data: { pullRunId } })
  }
  // First: a pass that comes now takes it up as well.
  await belongsTo(run.id)
  const queued = await queueAgain(db, run, by, now, {
    askedBy: by,
    // The words are the team's now, not only its rule.
    ...(run.merge
      ? {}
      : { trigger: "button", toFix: text.slice(0, 1000), judging: false }),
  })
  if (!queued.ok) {
    await belongsTo(null)
    return queued
  }
  await wakeRepo(db, repoId, "asked in the chat")
  return ok({ sent: false })
}

/** Back to the fixer for what a person wrote, out of the line for the merge. */
export async function queueAgain(
  db: Db,
  run: PullRun,
  by: string,
  now: Date,
  extra: Parameters<typeof movePull>[2] = {},
): Promise<Result> {
  const { repoId, prNumber: number } = run
  const out = await takeOutOfLine(db, { repoId, number, by, now })
  if (!out.ok) return out
  const queued = await movePull(
    db,
    run,
    {
      ...(run.state === "queued"
        ? {}
        : { ...FROM_THE_START, failures: startOver(run) }),
      fresh: true,
      ...extra,
    },
    now,
    "Queued",
    PULL_RUN.by(by, false),
  )
  return queued ? ok() : fail("CONFLICT", MERGE.again)
}
