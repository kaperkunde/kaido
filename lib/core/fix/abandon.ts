import type { CloseAdvice } from "@/lib/core/contracts/verdict"
import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"
import type { AbandonReason } from "@/lib/generated/prisma/enums"
import { ABANDON } from "@/lib/strings/fix"

import {
  ASK_MARK,
  ASK_RULES,
  ISSUE_ASKS,
  readAsk,
  splitForm,
  type Said,
} from "./ask"
import { answerHeld } from "./question"
import { mayRead } from "./rest"
import { scrub } from "./scrub"
import { eventAt } from "./store"

/**
 * How a session says it ends without a change: the first line of its last
 * message, then why. The session has read public text, so only the reason,
 * one of a closed list, has any effect.
 */

export const ABANDON_MARK = "KAIDO-ABANDON:"
/** Room for findings, a recommendation and the question itself. */
export const NOTE_MAX = 4000
export const NOTE_CUT = "[The start was cut for length.]"

const FIRST_LINE =
  /^KAIDO-ABANDON: (already_fixed|not_a_bug|needs_person)[ \t]*$/

const HOW = [
  "- End without a change only for a reason below. Then push nothing, and make your last message exactly this, with nothing before it and no code block:",
  `${ABANDON_MARK} <reason>`,
  "<what you checked and found>",
  "  already_fixed: the code you started from no longer has the problem, or has what is asked for. Line 1 says where.",
  "  not_a_bug: the report says something is broken, and it works as it is meant to. Never for a request for something new.",
]

/**
 * The fixer would close the pull request it works on, and why follows
 * (`lib/core/pulls/task.ts`). A person decides. For an issue it was the second
 * line, with a reason, before that became a choice in the form.
 */
export const CLOSE_MARK = "KAIDO-CLOSE:"

/** Also in the topic on asking (`topics.ts`). */
export const NEEDS_PERSON =
  "needs_person: only when (a) you could not make the problem happen and found no cause: say what you tried; (b) the cause is outside this repository, or these rules forbid the change: say where or which; (c) only a person can do a step, like a setting, permission, secret or sign-in: say exactly what and where; or (d) the team asked to be asked, or a choice about scope that the code, its docs and the team's comments do not settle changes what users get, breaks what others rely on, or goes well beyond the issue: ask one question. A hard problem, or a choice between ways to solve it, is no reason: decide it yourself."

const rules = (ask: string[]) =>
  [...HOW, `  ${NEEDS_PERSON}`, ...ask].join("\n")

export const ABANDON_RULES = rules(ASK_RULES)

/** For a task without room: a question asked so is shown with its note. */
export const SHORT_ABANDON_RULES = rules([
  "  First finish and push all that does not need it. Put what to do or answer, why, and the options on its own last line.",
])

/** For a session that looks the rest up. */
export const BRIEF_ABANDON_RULES = [
  ...HOW,
  "  needs_person: you found no cause, it is outside this repository, these rules forbid the change, only a person can do a step, the team wants to be asked, or nothing settles a choice about scope that changes much for users. A hard problem is no reason. First push what does not need it.",
].join("\n")

/**
 * Beside the rules above, where a task has room. The other two reasons close
 * an issue themselves, so they are narrow: a request nobody should build, say,
 * fits neither.
 */
export const CLOSE_RULE =
  "- If it is best closed without a change and no reason above fits, as with a request better not built, or you are not sure that it is fixed, end with needs_person too and recommend the close_ action that fits."

/** For a session that only reproduces: what stops it is "not reproduced". */
export const REPRODUCER_ABANDON_RULES = HOW.join("\n")

const CLOSE_LINE =
  /^KAIDO-CLOSE: (wont_fix|not_a_bug|already_fixed)[.:,]? +(\S.*)$/
const WHY_MAX = 300

/**
 * A stored note, with the advice on its first line apart, as sessions gave it
 * before it was a choice in their form. It has no effect but a button.
 */
export function readCloseAdvice(note: string | null): {
  advice: CloseAdvice | null
  note: string | null
} {
  const [first = "", ...rest] = (note ?? "").split("\n")
  const found = CLOSE_LINE.exec(first)
  if (!found) return { advice: null, note }
  const [, reason, why = ""] = found
  return {
    advice: {
      reason:
        reason === "already_fixed"
          ? "fixed"
          : (reason as CloseAdvice["reason"]),
      why,
    },
    note: rest.join("\n").trim() || why,
  }
}

/** All that a stored note holds: the advice, the form, and the rest. */
export function readSaid(
  stored: string | null,
  allowed = ISSUE_ASKS,
): Said & { advice: CloseAdvice | null } {
  const { advice, note } = readCloseAdvice(stored)
  return { advice, ...readAsk(note, allowed) }
}

export type Abandoned = { reason: AbandonReason; note: string }

/** The end of a text that is too long: that is where the question is. */
export function keepEnd(text: string, max: number): string {
  if (text.length <= max) return text
  const tail = text.slice(-(max - NOTE_CUT.length - 1))
  // From a whole line, unless that would lose most of it.
  const line = tail.indexOf("\n")
  const whole =
    line >= 0 && line < tail.length / 4 ? tail.slice(line + 1) : tail
  return `${NOTE_CUT}\n${whole}`
}

/** A session's words with their line breaks, without secrets. */
export function plain(lines: string[]): string {
  return scrub(
    lines
      .join("\n")
      // Invisible characters go first: they could hide a secret.
      .replace(/\t/g, " ")
      .replace(/(?!\n)[\p{Cc}\p{Cf}]/gu, ""),
  )
    .replace(/[ ]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

/** What the session's last message abandons with, or null. */
export function readAbandon(message: string | undefined): Abandoned | null {
  if (!message) return null
  const [first = "", ...rest] = message.trim().split(/\r\n?|\n|\u2028|\u2029/)
  const reason = FIRST_LINE.exec(first)?.[1] as AbandonReason | undefined
  if (!reason) return null
  const whole = plain(rest)
  if (!whole) return null
  // A form is kept whole, apart from what a long note is cut to.
  const split = splitForm(whole)
  const fits = split !== null && split.form.length <= NOTE_MAX
  const said = fits ? split.rest : whole
  const form = fits ? `${ASK_MARK} ${split.form}` : null
  const withForm = (note: string) =>
    [note, form].filter((part) => part !== null && part !== "").join("\n")
  const [line = "", ...more] = said.split("\n")
  if (reason !== "needs_person" || !CLOSE_LINE.test(line)) {
    return { reason, note: withForm(keepEnd(said, NOTE_MAX)) }
  }
  // Kept at the start, where a long note is cut.
  const advice = line.slice(0, WHY_MAX + 30)
  const note = keepEnd(more.join("\n").trim(), NOTE_MAX - advice.length - 1)
  return { reason, note: withForm(note ? `${advice}\n${note}` : advice) }
}

/** The run of an issue that last stopped for a person, if that still stands. */
async function stopped(db: Db, issueId: string, except?: string) {
  const found = await db.fixRun.findFirst({
    where: {
      issueId,
      OR: [
        { state: { in: ["paused", "abandoned"] } },
        // Ended while it waited: the question still stands.
        { state: "cancelled", abandonReason: "needs_person" },
      ],
      ...(except ? { id: { not: except } } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { number: "desc" }],
  })
  if (found?.abandonReason !== "needs_person") return null
  // A fix merged since then settled it.
  const merged = await db.fixRun.count({
    where: { issueId, state: "merged", updatedAt: { gte: found.createdAt } },
  })
  return merged > 0 ? null : found
}

/**
 * The run of an issue whose own session an answer goes to, or null. A run from
 * before sessions were kept too, while nothing was tried after it: its session
 * is archived, and may still come back.
 */
export async function waitingRun(
  db: Db,
  issueId: string,
): Promise<FixRun | null> {
  const paused = await db.fixRun.findFirst({
    where: { issueId, state: "paused" },
    orderBy: { number: "desc" },
  })
  if (paused) return paused
  const found = await stopped(db, issueId)
  if (
    found?.state !== "abandoned" ||
    found.reproduceOnly ||
    !found.sessionId ||
    !found.abandonNote
  ) {
    return null
  }
  const later = await db.fixRun.count({
    where: { issueId, reproduceOnly: false, number: { gt: found.number } },
  })
  return later > 0 ? null : found
}

/**
 * The question the fixer is waiting on for an issue, if it is, with the
 * repository and strategy of the run that asked: an answer goes back there.
 */
export async function openQuestion(db: Db, issueId: string) {
  const found = await stopped(db, issueId)
  if (!found?.abandonNote) return null
  const waiting = await waitingRun(db, issueId)
  const held = answerHeld(found)
    ? await db.repo.findUnique({
        where: { id: found.repoId },
        select: { fullName: true },
      })
    : null
  return {
    note: found.abandonNote,
    run: {
      runId: found.id,
      repoId: found.repoId,
      strategy: found.strategy,
      resumes: waiting?.id === found.id,
      answeredFor: held?.fullName ?? null,
    },
  }
}

/**
 * Whether the fixer stopped for a person and nobody on the team commented
 * since. The next session then decides for itself. `except`: a run that asked
 * nothing, as it gave the issue away.
 */
export async function unanswered(
  db: Db,
  issueId: string,
  except?: string,
): Promise<boolean> {
  const found = await stopped(db, issueId, except)
  if (!found) return false
  const since =
    eventAt(found, ABANDON.asked) ??
    eventAt(found, ABANDON.timeline) ??
    found.updatedAt
  const comments = await db.activityEntry.count({
    where: { issueId, type: "fixer_comment", createdAt: { gt: since } },
  })
  return comments === 0
}

/**
 * What an earlier run of the issue stopped for a person with, or null. A
 * trusted run takes only what was written from reports that are still trusted.
 */
export async function askedBefore(
  db: Db,
  run: FixRun,
  trustedReportIds: string[] | null,
): Promise<string | null> {
  const found = await stopped(db, run.issueId, run.id)
  return found && mayRead(run, found, trustedReportIds)
    ? found.abandonNote
    : null
}
