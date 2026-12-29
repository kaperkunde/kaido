import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { getFixer } from "@/lib/core/fix/fixer"
import { pullIsHeld } from "@/lib/core/fix/pause-held"
import { scrub } from "@/lib/core/fix/scrub"
import { wakeRepo } from "@/lib/core/fix/queue"
import { REPLY_RULE } from "@/lib/core/chat/reply-rule"
import type { Db } from "@/lib/db"
import { COMMENTS } from "@/lib/strings/fix"
import { MERGE, PULL_RUN } from "@/lib/strings/pulls"
import { STATE_ERRORS } from "@/lib/strings/state"

import { fixClaim } from "./claims"
import { look } from "./look"
import { activeKey } from "./store"

/**
 * A person asks for a change of a pull request that is no issue's, in the chat
 * or with Fix where nothing is red.
 * Its session at work gets the words; else the fixer takes it up with them. It
 * merges nothing.
 */
export async function fixPull(
  db: Db,
  input: {
    orgId: string
    repoId: string
    number: number
    text: string
    by: string
    now: Date
  },
): Promise<Result<{ sent: boolean }>> {
  const { orgId, repoId, number, text, by, now } = input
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
  if (running?.state === "running" && running.sessionId) {
    const sent = await getFixer().send(
      running.sessionId,
      [COMMENTS.message, scrub(text), REPLY_RULE].join("\n\n"),
    )
    // Not taken: it is in what the next session reads.
    return ok({ sent: sent.ok })
  }
  if (running) return ok({ sent: false })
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
  await db.pullRun.createMany({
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
  await wakeRepo(db, repoId, "asked in the chat")
  return ok({ sent: false })
}
