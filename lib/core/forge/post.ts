import { publishable } from "./outlet"
import { forgeFor } from "./adapters"
import type { PullRef } from "@/lib/core/cards/types"
import type { Db } from "@/lib/db"
import type { ForgePost } from "@/lib/generated/prisma/client"
import { forgeNames } from "@/lib/strings/forge"

/**
 * Comments that a person writes in Kaido and that also go to the forge. Each is
 * a row first, so a forge that does not answer loses none, and each carries a
 * mark of its own there: one that may have arrived is looked for before it is
 * sent again, so none is posted twice.
 */

/** After the n-th failure, wait this long; then it stays failed. */
const BACKOFF_MINUTES = [1, 5, 30, 120, 720]
/** One that was being sent this long ago was cut off. */
const LEASE_MS = 5 * 60_000
const PER_TICK = 20
/** Two clocks: the forge's may be behind. */
const SKEW_MS = 10 * 60_000

const markOf = (id: string) => `<!-- kaido-comment ${id} -->`

/** What people outside would read: no addresses, and nobody is pinged. */
const bodyOf = (post: ForgePost) =>
  `${publishable(post.body)}\n\n${markOf(post.id)}`

export async function queuePost(
  db: Db,
  post: {
    orgId: string
    issueId: string | null
    repoId: string
    number: number
    body: string
    now: Date
  },
): Promise<ForgePost> {
  const { now, ...data } = post
  return db.forgePost.create({
    data: { ...data, nextAttemptAt: now, createdAt: now },
  })
}

/** The confidential issue it would tell of. Read again right before. */
const isConfidential = async (db: Db, { issueId, repoId, number }: ForgePost) =>
  (await db.issue.count({
    where: {
      confidential: true,
      OR: [
        { id: issueId ?? "" },
        { fixRuns: { some: { repoId, prNumber: number } } },
      ],
    },
  })) > 0

/**
 * Those Kaido gave up on, for a person to see. A confidential issue's never
 * leave, so nothing is missing there.
 */
export async function failedPosts(
  db: Db,
  about: { issueId: string } | { pull: PullRef },
): Promise<(ForgePost & { forge: string })[]> {
  const rows = await db.forgePost.findMany({
    where: {
      state: "failed",
      ...("issueId" in about ? { issueId: about.issueId } : about.pull),
    },
    orderBy: { createdAt: "asc" },
    include: {
      repo: { select: { connection: { select: { provider: true } } } },
    },
  })
  const secret = await Promise.all(rows.map((row) => isConfidential(db, row)))
  return rows
    .filter((_, index) => !secret[index])
    .map(({ repo, ...row }) => ({
      ...row,
      forge: forgeNames[repo.connection.provider],
    }))
}

/** Tries one of them again now, with all its tries anew. Null: it is gone. */
export async function postAgain(
  db: Db,
  { orgId, id, now }: { orgId: string; id: string; now: Date },
): Promise<ForgePost | null> {
  await db.forgePost.updateMany({
    where: { id, orgId, state: "failed" },
    // Not from the first: it may have arrived, so it is looked for.
    data: { state: "pending", attempts: 1, nextAttemptAt: now },
  })
  const post = await db.forgePost.findFirst({ where: { id, orgId } })
  if (post?.state !== "pending") return post
  return (await sendPost(db, post, now)) ?? post
}

type Sent = { ok: true } | { ok: false; error: string; final?: boolean }

async function send(db: Db, post: ForgePost): Promise<Sent> {
  if (await isConfidential(db, post)) {
    return { ok: false, error: "the issue is confidential", final: true }
  }
  const linked = await forgeFor(db, post.repoId)
  if (!linked.ok) return { ok: false, error: linked.code }
  if (post.attempts > 0) {
    const there = await linked.forge.hasComment(
      linked.repo,
      post.number,
      markOf(post.id),
      new Date(post.createdAt.getTime() - SKEW_MS),
    )
    // Not known: better late than twice.
    if (!there.ok) return { ok: false, error: there.code }
    if (there.found) return { ok: true }
  }
  const made = await linked.forge.commentOnIssue(
    linked.repo,
    post.number,
    bodyOf(post),
  )
  return made.ok
    ? { ok: true }
    : { ok: false, error: made.code, final: made.code === "NOT_FOUND" }
}

/** Sends one that is due. Null: another pass has it. */
export async function sendPost(
  db: Db,
  post: ForgePost,
  now: Date,
): Promise<ForgePost | null> {
  // Counted before the call: after a crash during it, it is looked for first.
  const { count } = await db.forgePost.updateMany({
    where: {
      id: post.id,
      state: post.state,
      attempts: post.attempts,
      nextAttemptAt: post.nextAttemptAt,
    },
    data: {
      state: "sending",
      attempts: { increment: 1 },
      nextAttemptAt: new Date(now.getTime() + LEASE_MS),
    },
  })
  if (count === 0) return null
  const sent = await send(db, post).catch((error: unknown): Sent => ({
    ok: false,
    // Only the class: a message may hold what was written.
    error: error instanceof Error ? error.name : "error",
  }))
  const wait = BACKOFF_MINUTES[post.attempts]
  return db.forgePost.update({
    where: { id: post.id },
    data: sent.ok
      ? { state: "sent", sentAt: now, lastError: null }
      : {
          state: sent.final || wait === undefined ? "failed" : "pending",
          lastError: sent.error,
          nextAttemptAt: new Date(now.getTime() + (wait ?? 0) * 60_000),
        },
  })
}

export async function sendPosts(db: Db, now: Date): Promise<number> {
  const due = await db.forgePost.findMany({
    where: {
      state: { in: ["pending", "sending"] },
      nextAttemptAt: { lte: now },
    },
    orderBy: { createdAt: "asc" },
    take: PER_TICK,
  })
  let sent = 0
  for (const post of due) {
    if ((await sendPost(db, post, now))?.state === "sent") sent++
  }
  return sent
}
