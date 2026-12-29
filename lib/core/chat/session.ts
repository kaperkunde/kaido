import type { FixerPoll } from "@/lib/core/contracts/fixer"
import { scrub } from "@/lib/core/fix/scrub"
import type { Db } from "@/lib/db"
import type { FixRun, PullRun } from "@/lib/generated/prisma/client"

import { addMessage, settle, whereOf, type About } from "./messages"
import { REPLY_MARK, REPLY_MAX } from "./reply-rule"

const REPLY = /^KAIDO-REPLY:[ \t]*([\s\S]*?)(?=^KAIDO-(?!REPLY:)|(?![\s\S]))/gm

/** A message with its answer to the chat apart. */
export function splitReply(text: string): {
  text: string
  reply: string | null
} {
  const said: string[] = []
  const rest = text.replace(REPLY, (_, words: string) => {
    said.push(words.replaceAll(REPLY_MARK, " ").trim())
    return ""
  })
  const reply = said.filter(Boolean).join("\n\n")
  return { text: rest.trimEnd(), reply: reply || null }
}

type Run =
  | { fix: Pick<FixRun, "id" | "issueId" | "orgId"> }
  | { pull: Pick<PullRun, "id" | "orgId" | "repoId" | "prNumber"> }

export const aboutRun = (run: Run): About =>
  "fix" in run
    ? { orgId: run.fix.orgId, issueId: run.fix.issueId }
    : {
        orgId: run.pull.orgId,
        pull: { repoId: run.pull.repoId, number: run.pull.prNumber },
      }

/** Keeps what the session answered, once however often it is read. */
export async function keepReply(
  db: Db,
  run: Run,
  words: string,
  now: Date,
): Promise<boolean> {
  const body = scrub(words.replace(/(?!\n)[\p{Cc}\p{Cf}]/gu, "").trim()).slice(
    0,
    REPLY_MAX,
  )
  if (!body) return false
  const about = aboutRun(run)
  const asked = await db.message.findFirst({
    where: { ...whereOf(about), from: "person" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  })
  const before = await db.message.count({
    where: {
      ...whereOf(about),
      from: "fixer",
      body,
      ...(asked ? { createdAt: { gte: asked.createdAt } } : {}),
    },
  })
  if (before > 0) return false
  await addMessage(db, about, {
    from: "fixer",
    body,
    ...("fix" in run ? { fixRunId: run.fix.id } : { pullRunId: run.pull.id }),
    now,
  })
  if ("fix" in run) await settle(db, about, "done")
  else {
    await db.message.updateMany({
      where: {
        ...whereOf(about),
        from: "person",
        state: "waiting",
        // What no session had yet is not answered by this.
        NOT: { pullRunId: { not: null }, sentAt: null },
      },
      data: { state: "done" },
    })
  }
  return true
}

/** The poll without the answer in its last message, which is kept. */
export async function heardReply<Poll extends FixerPoll>(
  db: Db,
  run: Run,
  poll: Poll,
  now: Date,
): Promise<Poll> {
  if (!poll.lastMessage?.text.includes(REPLY_MARK)) return poll
  const { text, reply } = splitReply(poll.lastMessage.text)
  // One at work may still be writing it.
  if (reply && poll.state !== "working") await keepReply(db, run, reply, now)
  return { ...poll, lastMessage: { ...poll.lastMessage, text } }
}
