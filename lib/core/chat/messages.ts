import type { PullRef } from "@/lib/core/cards/types"
import { scrub } from "@/lib/core/fix/scrub"
import { quoteUntrusted } from "@/lib/core/security/quote"
import type { Db } from "@/lib/db"
import { Prisma, type Message } from "@/lib/generated/prisma/client"
import type { MessageFrom } from "@/lib/generated/prisma/enums"

import { REPLY_RULE } from "./reply-rule"

/**
 * What is said about an issue or a pull request: the chat, and the comments on
 * a pull request without an issue. A person's words are the team's. All others
 * are quoted as untrusted wherever they reach a prompt.
 */

export type About =
  { orgId: string; issueId: string } | { orgId: string; pull: PullRef }

export const whereOf = (about: About): Prisma.MessageWhereInput =>
  "issueId" in about
    ? { orgId: about.orgId, issueId: about.issueId }
    : {
        orgId: about.orgId,
        repoId: about.pull.repoId,
        prNumber: about.pull.number,
      }

export const MESSAGE_MAX = 4000
const SHOWN = 100

export const messagesOf = async (
  db: Db,
  about: About,
  take = SHOWN,
): Promise<Message[]> =>
  (
    await db.message.findMany({
      where: whereOf(about),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take,
    })
  ).reverse()

export function addMessage(
  db: Db,
  about: About,
  message: {
    from: MessageFrom
    body: string
    now: Date
  } & Partial<
    Pick<
      Prisma.MessageUncheckedCreateInput,
      | "authorId"
      | "authorName"
      | "comment"
      | "state"
      | "activityId"
      | "fixRunId"
      | "pullRunId"
    >
  >,
): Promise<Message> {
  const { now, ...rest } = message
  return db.message.create({
    data: {
      orgId: about.orgId,
      ...("issueId" in about
        ? { issueId: about.issueId }
        : { repoId: about.pull.repoId, prNumber: about.pull.number }),
      ...rest,
      createdAt: now,
    },
  })
}

/** Everything a person wrote is answered, or nobody will. */
export async function settle(
  db: Db,
  about: About,
  state: "done" | "failed",
  id?: string,
): Promise<void> {
  await db.message.updateMany({
    where: {
      ...whereOf(about),
      from: "person",
      state: "waiting",
      ...(id ? { id } : {}),
    },
    data: { state },
  })
}

const PROMPT_MAX = 8000
const EACH_MAX = 1500

/**
 * What was said so far, for a later run of triage or the fixer. Oldest first,
 * and the newest that fit. `persons` false leaves out a person's words that are
 * among the issue's comments already, and `trusted` all but a person's.
 */
export async function saidBefore(
  db: Db,
  about: About,
  { persons, trusted = false }: { persons: boolean; trusted?: boolean },
): Promise<string | null> {
  const lines: string[] = []
  let used = 0
  const all = await messagesOf(db, about, 40)
  for (const row of all.reverse()) {
    const { from, body, authorName, comment } = row
    if (from === "kaido" || (trusted && from !== "person")) continue
    if (from === "person" && !persons && row.activityId) continue
    const text = scrub(body)
    const line =
      from === "person"
        ? `The team${comment ? ", as a comment" : ""}: ${text.slice(0, EACH_MAX)}`
        : `${from === "forge" ? `Somebody on the forge${authorName ? ` (${authorName.replace(/[^\w.-]/g, "")})` : ""}` : from === "fixer" ? "The fixer" : "Triage"}:\n${quoteUntrusted(text, { label: from, maxLength: EACH_MAX })}`
    if (used + line.length > PROMPT_MAX) break
    used += line.length
    lines.push(line)
  }
  return lines.length > 0 ? lines.reverse().join("\n") : null
}

/** The same for a session on a pull request: `rule` where a person waits. */
export async function pullTalk(
  db: Db,
  run: { orgId: string; repoId: string; prNumber: number },
): Promise<{ said: string | null; replyRule: string | null }> {
  const about = {
    orgId: run.orgId,
    pull: { repoId: run.repoId, number: run.prNumber },
  }
  const waiting = await db.message.count({
    where: { ...whereOf(about), from: "person", state: "waiting" },
  })
  return {
    said: await saidBefore(db, about, { persons: true }),
    replyRule: waiting > 0 ? REPLY_RULE : null,
  }
}
