import { UNTRUSTED_RULE, quoteUntrusted } from "@/lib/core/security/quote"
import { heardOn } from "@/lib/core/trust/evaluate"
import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"
import { RESUME } from "@/lib/strings/fix"

import { leftOutOf } from "./keyless"
import { scrub } from "./scrub"
import { timelineOf } from "./store"

/** What a reporter answered while the fixer had the issue. */

const REPLIES_MAX = 5

/** When its session last got something to work with. */
function lastTold(run: FixRun): Date {
  const last = timelineOf(run).findLast(
    ({ event }) => event === "Session started" || event === RESUME.resumed,
  )
  return last ? new Date(last.at) : run.createdAt
}

/** The replies its session has not had, as one part of a message. */
export async function repliesFor(db: Db, run: FixRun): Promise<string | null> {
  // A trusted run reads nothing that others wrote (`answered`).
  if (run.trustedPerson) return null
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: run.issueId },
    select: { id: true, orgId: true, appId: true },
  })
  // Nor does one that was until its requester answered: only their words.
  const heard = await heardOn(db, issue)
  const replies = await db.report.findMany({
    where: {
      issueId: run.issueId,
      kind: "reply",
      channel: { not: "fixer" },
      pendingEmail: false,
      createdAt: { gt: lastTold(run) },
      NOT: await leftOutOf(db, run),
      ...(heard ? { reporterId: { in: heard } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: REPLIES_MAX,
    select: { text: true },
  })
  if (replies.length === 0) return null
  return [
    RESUME.replied,
    UNTRUSTED_RULE,
    ...replies
      .reverse()
      .map(({ text }) =>
        quoteUntrusted(scrub(text), { label: "reply", maxLength: 4000 }),
      ),
  ].join("\n\n")
}

/**
 * The run goes on with what its reporter answered. A reply is not trusted, so
 * a run that was built on trust is an ordinary one from here on, and a person
 * merges what comes of it.
 */
export async function answered(db: Db, run: FixRun, now: Date): Promise<void> {
  if (!run.trustedPerson) return
  await db.fixRun.updateMany({
    where: { id: run.id, state: run.state },
    data: {
      trustedPerson: null,
      trustedRequesterId: null,
      trustedName: null,
      trustedReportIds: [],
      strategy: run.strategy === "branch_only" ? "branch_only" : "pr",
      deliveryByRules: false,
      updatedAt: now,
    },
  })
}
