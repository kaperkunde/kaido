import { addMessage } from "@/lib/core/chat/messages"
import { replyRule } from "@/lib/core/chat/reply-rule"
import { toldOfTools } from "@/lib/core/fix/ask-call"
import { fixerOf } from "@/lib/core/fix/fixer"
import { scrub } from "@/lib/core/fix/scrub"
import type { Db } from "@/lib/db"
import type { Message, PullRun } from "@/lib/generated/prisma/client"
import { CHAT } from "@/lib/strings/chat"
import { COMMENTS } from "@/lib/strings/fix"

import { movePull } from "./store"

/**
 * What a person asked of a run in the chat and no session of it has had. A
 * message is the run's by `pullRunId`, and `sentAt` says that a session got it.
 * Until then the run neither ends as done nor merges.
 */

export const unheardOf = (db: Db, runId: string): Promise<Message[]> =>
  db.message.findMany({
    where: {
      pullRunId: runId,
      from: "person",
      state: "waiting",
      sentAt: null,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  })

export const markHeard = (db: Db, messages: Message[], now: Date | null) =>
  db.message.updateMany({
    where: { id: { in: messages.map(({ id }) => id) } },
    data: { sentAt: now },
  })

/** As a session gets it that is told more than this. */
export const unheardWords = (run: PullRun, messages: Message[]) =>
  messages.length > 0
    ? [
        COMMENTS.message,
        ...messages.map(({ body }) => scrub(body)),
        replyRule(toldOfTools(run)),
      ]
    : []

/**
 * Gives them to the run's session at work. True: it has them, and what it said
 * before does not end the run any more. Null: there are none.
 */
export async function tellUnheard(
  db: Db,
  run: PullRun,
  now: Date,
): Promise<boolean | null> {
  const messages = await unheardOf(db, run.id)
  if (messages.length === 0) return null
  if (!run.sessionId) return false
  const fixer = await fixerOf(db, run)
  const poll = await fixer.poll(run.sessionId)
  if (!poll.ok || poll.state === "gone") return false
  const said = Date.parse(poll.lastMessage?.at ?? "")
  // Written first: a pass that reads the old end meanwhile does nothing with it.
  const told = await movePull(
    db,
    run,
    { heardAt: Number.isNaN(said) ? now : new Date(said), startedAt: now },
    now,
  )
  if (!told) return false
  await markHeard(db, messages, now)
  const sent = await fixer.send(
    run.sessionId,
    unheardWords(run, messages).join("\n\n"),
  )
  if (sent.ok) return true
  await markHeard(db, messages, null)
  await movePull(
    db,
    told,
    { heardAt: run.heardAt, startedAt: run.startedAt },
    now,
  )
  return false
}

/** The run is over, and nobody reads them any more. */
export async function leaveUnheard(db: Db, run: PullRun, now: Date) {
  const messages = await unheardOf(db, run.id)
  if (messages.length === 0) return
  await db.message.updateMany({
    where: { id: { in: messages.map(({ id }) => id) } },
    data: { state: "failed" },
  })
  const about = {
    orgId: run.orgId,
    pull: { repoId: run.repoId, number: run.prNumber },
  }
  await addMessage(db, about, {
    from: "kaido",
    body: CHAT.noFixer(CHAT.ended),
    now,
  })
}
