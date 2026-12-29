import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { Copy } from "@/lib/core/cards/types"
import type { Decider } from "@/lib/core/contracts/seams"
import { addFixerComment, REPEAT_MS } from "@/lib/core/fix/comments"
import { withLock } from "@/lib/core/forge/lock"
import { queuePost, sendPost } from "@/lib/core/forge/post"
import { isHidden, sharesWordsWith } from "@/lib/core/issues/private-words"
import type { Db } from "@/lib/db"
import type { ForgePost, Message } from "@/lib/generated/prisma/client"
import { COMMENT_SAID } from "@/lib/strings/chat"
import { forgeNames } from "@/lib/strings/forge"

import { addMessage, whereOf, type About } from "./messages"
import { aboutOf, type Target } from "./talk"

/**
 * A person's comment. It is kept in Kaido, starts nothing, and whoever has the
 * issue reads it on their next turn. It also goes to the forge where the issue
 * has a copy, or on the pull request it is about.
 */

export type Place = Copy & { repoId: string; number: number }

/** Where a comment also goes, or null where it stays in Kaido. */
export async function placeOf(db: Db, about: About): Promise<Place | null> {
  if ("pull" in about) {
    const { repoId, number } = about.pull
    // The pull request of a confidential issue that is closed by now.
    const kept = await db.fixRun.count({
      where: { repoId, prNumber: number, issue: { confidential: true } },
    })
    const repo = await db.repo.findUnique({
      where: { id: repoId },
      include: { connection: { select: { provider: true } } },
    })
    if (!repo || kept > 0) return null
    return {
      repoId,
      number,
      forge: forgeNames[repo.connection.provider],
      // Not known: said as if it were.
      public: repo.private !== true,
    }
  }
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: about.issueId },
    include: {
      forgeRepo: { include: { connection: { select: { provider: true } } } },
    },
  })
  const { forgeRepo, forgeNumber, confidential } = issue
  if (confidential || !forgeRepo || !forgeNumber) return null
  return {
    repoId: forgeRepo.id,
    number: forgeNumber,
    forge: forgeNames[forgeRepo.connection.provider],
    public: forgeRepo.private !== true,
  }
}

/** So many words in a row are a quote. */
const QUOTE_WORDS = 8
/** So many can be one, or an everyday phrase: a person says which. */
const PHRASE_WORDS = 4
/** A private text shorter than a phrase counts whole, from so many words on. */
const SHORT_TEXT_WORDS = 3

const wordsOf = (text: string) =>
  text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

/**
 * What was written out of sight of who reads this place: every report that did
 * not come from the forge, and what came from a private repository that is not
 * the place itself. Of a pull request, that of every issue it was made for.
 */
async function hiddenWords(
  db: Db,
  issueId: string | null,
  place: Place,
): Promise<string[]> {
  const runs = await db.fixRun.findMany({
    where: { repoId: place.repoId, prNumber: place.number },
    distinct: ["issueId"],
    select: { issueId: true },
  })
  const issues = {
    issueId: {
      in: await sharesWordsWith(db, [
        ...new Set([
          ...runs.map((run) => run.issueId),
          ...(issueId ? [issueId] : []),
        ]),
      ]),
    },
  }
  const [reports, comments] = await Promise.all([
    db.report.findMany({
      where: issues,
      select: {
        text: true,
        channel: true,
        repoId: true,
        repo: { select: { private: true } },
      },
    }),
    db.message.findMany({
      where: { ...issues, from: "forge" },
      select: { body: true, forgeRef: true },
    }),
  ])
  const from = comments.map(({ body, forgeRef }) => ({
    text: body,
    channel: "forge" as const,
    repoId: forgeRef?.split(":")[0] ?? null,
  }))
  const repos = await db.repo.findMany({
    where: { id: { in: from.flatMap(({ repoId }) => repoId ?? []) } },
    select: { id: true, private: true },
  })
  return [
    ...reports,
    ...from.map((one) => ({
      ...one,
      repo: repos.find(({ id }) => id === one.repoId) ?? null,
    })),
  ]
    .filter((one) => isHidden(one, place.repoId))
    .map(({ text }) => text)
}

/** Whether so many words in a row are in both. */
function sharesRun(words: string[], theirs: string[], length: number) {
  const all = ` ${theirs.join(" ")} `
  for (let at = 0; at + length <= words.length; at++) {
    if (all.includes(` ${words.slice(at, at + length).join(" ")} `)) return true
  }
  return false
}

/** How much it repeats of what this place does not have already. */
async function repeatsHidden(
  db: Db,
  issueId: string | null,
  place: Place,
  text: string,
): Promise<"quote" | "phrase" | null> {
  const words = wordsOf(text)
  if (words.length < SHORT_TEXT_WORDS) return null
  const hidden = (await hiddenWords(db, issueId, place)).map(wordsOf)
  if (hidden.some((theirs) => sharesRun(words, theirs, QUOTE_WORDS))) {
    return "quote"
  }
  const phrase = hidden.some(
    (theirs) =>
      theirs.length >= SHORT_TEXT_WORDS &&
      sharesRun(words, theirs, Math.min(theirs.length, PHRASE_WORDS)),
  )
  return phrase ? "phrase" : null
}

export type Commented = {
  about: About
  /** The message that holds it: a pull request without an issue has no other. */
  message: Message | null
  /** Where it also went, or goes when the forge answers again. */
  posted: "sent" | "waits" | "failed" | null
  /** Why it stayed in Kaido though there is a copy. */
  kept: string | null
}

type CommentInput = {
  orgId: string
  target: Target
  text: string
  /** What the person chose where it repeats a few words from a private report. */
  repeats?: "post" | "keep"
  by: Decider
  now: Date
}

export async function comment(
  db: Db,
  input: CommentInput,
): Promise<Result<Commented>> {
  const found = await aboutOf(db, input.orgId, input.target)
  if (!found.ok) return found
  const { about } = found
  const key =
    "issueId" in about
      ? about.issueId
      : `${about.pull.repoId}#${about.pull.number}`
  // One after the other: the second of a double click finds the first's post.
  return withLock(`comment:${key}`, () => save(db, about, input))
}

async function save(
  db: Db,
  about: About,
  { orgId, target, text, repeats, by, now }: CommentInput,
): Promise<Result<Commented>> {
  const issueId = "issueId" in about ? about.issueId : null
  // About a pull request that is an issue's: on that one, as asked.
  const place = await placeOf(db, about).then((own) =>
    "repoId" in target && issueId ? placeOfPull(db, issueId, target) : own,
  )
  const repeated = place && (await repeatsHidden(db, issueId, place, text))
  // Asked before anything is saved: the answer comes with the same comment.
  if (repeated === "phrase" && place?.public && !repeats) {
    return fail("CONFLICT", COMMENT_SAID.repeats(place.forge), {
      field: "repeats",
    })
  }
  const since = new Date(now.getTime() - REPEAT_MS)
  let message: Message | null = null
  let again: boolean
  if (issueId) {
    const saved = await addFixerComment(db, {
      issueId,
      body: text,
      by,
      now,
      saveOnly: true,
    })
    if (!saved.ok) return saved
    again = saved.repeated
  } else {
    const before = await db.message.findFirst({
      where: {
        ...whereOf(about),
        from: "person",
        comment: true,
        authorId: by.userId,
        body: text,
        createdAt: { gt: since },
      },
      orderBy: { createdAt: "desc" },
    })
    again = before !== null
    message =
      before ??
      (await addMessage(db, about, {
        from: "person",
        authorId: by.userId,
        authorName: by.name,
        body: text,
        comment: true,
        now,
      }))
  }
  const done = { about, message, posted: null, kept: null }
  if (!place) return ok(done)
  if (repeated === "quote") {
    return ok({ ...done, kept: COMMENT_SAID.quotes })
  }
  if (repeated === "phrase" && repeats === "keep") {
    return ok({ ...done, kept: COMMENT_SAID.asChosen })
  }
  const { repoId, number } = place
  const before = again
    ? await db.forgePost.findFirst({
        where: {
          issueId,
          repoId,
          number,
          body: text,
          createdAt: { gt: since },
        },
        orderBy: { createdAt: "desc" },
      })
    : null
  const post =
    before ??
    (await queuePost(db, { orgId, issueId, repoId, number, body: text, now }))
  const sent = before ?? (await sendPost(db, post, now))
  return ok({ ...done, posted: postedAs(sent) })
}

export const postedAs = (
  post: ForgePost | null,
): "sent" | "waits" | "failed" =>
  post?.state === "sent" || post?.state === "failed" ? post.state : "waits"

async function placeOfPull(
  db: Db,
  issueId: string,
  pull: { repoId: string; number: number },
): Promise<Place | null> {
  const { confidential, orgId } = await db.issue.findUniqueOrThrow({
    where: { id: issueId },
    select: { confidential: true, orgId: true },
  })
  return confidential ? null : placeOf(db, { orgId, pull })
}
