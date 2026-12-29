import { ok, type Result } from "@kaperkunde/next-kit"

import type { Copy } from "@/lib/core/cards/types"
import type { Decider } from "@/lib/core/contracts/seams"
import { addFixerComment } from "@/lib/core/fix/comments"
import { queuePost, sendPost } from "@/lib/core/forge/post"
import type { Db } from "@/lib/db"
import { COMMENT_SAID } from "@/lib/strings/chat"
import { forgeNames } from "@/lib/strings/forge"

import { addMessage, type About } from "./messages"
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

const wordsOf = (text: string) =>
  text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

/** Whether it repeats words of a report that is not on the forge already. */
async function quotesReport(db: Db, about: About, text: string) {
  if (!("issueId" in about)) return false
  const reports = await db.report.findMany({
    where: { issueId: about.issueId, channel: { not: "forge" } },
    select: { text: true },
  })
  const words = wordsOf(text)
  const runs = new Set<string>()
  for (let at = 0; at + QUOTE_WORDS <= words.length; at++) {
    runs.add(words.slice(at, at + QUOTE_WORDS).join(" "))
  }
  if (runs.size === 0) return false
  return reports.some((report) => {
    const theirs = ` ${wordsOf(report.text).join(" ")} `
    return [...runs].some((run) => theirs.includes(` ${run} `))
  })
}

export async function comment(
  db: Db,
  input: {
    orgId: string
    target: Target
    text: string
    by: Decider
    now: Date
  },
): Promise<
  Result<{
    about: About
    /** Where it also went, or goes when the forge answers again. */
    posted: "sent" | "waits" | null
    /** Why it stayed in Kaido though there is a copy. */
    kept: string | null
  }>
> {
  const { orgId, target, text, by, now } = input
  const found = await aboutOf(db, orgId, target)
  if (!found.ok) return found
  const { about } = found
  const issueId = "issueId" in about ? about.issueId : null
  // About a pull request that is an issue's: on that one, as asked.
  const place = await placeOf(db, about).then((own) =>
    "repoId" in target && issueId ? placeOfPull(db, issueId, target) : own,
  )
  if (issueId) {
    const saved = await addFixerComment(db, {
      issueId,
      body: text,
      by,
      now,
      saveOnly: true,
    })
    if (!saved.ok) return saved
  } else {
    await addMessage(db, about, {
      from: "person",
      authorId: by.userId,
      authorName: by.name,
      body: text,
      comment: true,
      now,
    })
  }
  if (!place) return ok({ about, posted: null, kept: null })
  if (await quotesReport(db, about, text)) {
    return ok({ about, posted: null, kept: COMMENT_SAID.quotes })
  }
  const post = await queuePost(db, {
    orgId,
    issueId,
    repoId: place.repoId,
    number: place.number,
    body: text,
    now,
  })
  const sent = await sendPost(db, post, now)
  return ok({
    about,
    posted: sent?.state === "sent" ? "sent" : "waits",
    kept: null,
  })
}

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
