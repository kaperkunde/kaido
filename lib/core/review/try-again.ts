import { firstSentences, joined } from "@/lib/core/cards/words"
import type { Ask, AskAction } from "@/lib/core/contracts/ask"
import type { Decision } from "@/lib/core/contracts/verdict"
import { cutAsk } from "@/lib/core/fix/ask"
import { oneLine } from "@/lib/core/fix/claude-sessions"
import { nameOfRest } from "@/lib/core/fix/note"
import { type Rest, restOf } from "@/lib/core/fix/rest"
import { FINAL_STATES } from "@/lib/core/fix/states"
import { timelineOf } from "@/lib/core/fix/store"
import { movesTo } from "@/lib/core/issues/move"
import { asReads, readsOf, suggestReads } from "@/lib/core/repos/reads"
import { usedBy } from "@/lib/core/repos/links"
import { shortRepo } from "@/lib/core/issues/labels"
import type { Db } from "@/lib/db"
import type { FixRun, Verdict } from "@/lib/generated/prisma/client"
import { QUESTION } from "@/lib/strings/cards"
import { LEFT } from "@/lib/strings/fix"
import { CARD } from "@/lib/strings/review"
import { TRY_AGAIN } from "@/lib/strings/state"

import { aboutIssue } from "./card"
import { putQuestion } from "./put-question"

/**
 * A fix that ended without solving its issue is a question to a person, never
 * an issue that nobody has. It stands like any other question: a verdict that
 * waits, with its card.
 */

/** The fixer's last run for an issue. One that only reproduces is none. */
export const lastFix = (db: Db, issueId: string) =>
  db.fixRun.findFirst({
    where: { issueId, reproduceOnly: false },
    orderBy: { number: "desc" },
  })

/** Why it did not solve its issue, in a sentence. */
export function whyOf(run: FixRun | null): string {
  if (!run || run.state === "merged") return TRY_AGAIN.reopened
  if (run.state === "branch_only") {
    return TRY_AGAIN.branch(run.branch ?? TRY_AGAIN.itsBranch)
  }
  const said = run.state === "failed" ? run.error : run.outcome
  const last = timelineOf(run).findLast(
    ({ event }) => event !== LEFT.mayWork,
  )?.detail
  const why = (said === "Stopped" ? last : said) ?? last ?? ""
  return TRY_AGAIN.ended(run.state === "failed", why)
}

/**
 * What a merged fix left. `short`: for a card, which has few sentences. `named`:
 * its question says what is open.
 */
function restWords(
  { open, byHand, change, held, unfiled, place, filed }: Rest,
  short = false,
  named = false,
): string {
  const cut = (text: string) =>
    short ? oneLine(firstSentences(text, 1), 220) : text
  if (!open) {
    return joined([
      TRY_AGAIN.needs(change!.repository, cut(change!.title)),
      held === "no_repo" ? TRY_AGAIN.notSetUp(change!.repository) : null,
    ])
  }
  if (byHand) {
    return joined([
      !short
        ? TRY_AGAIN.byHand(joined([open, byHand]))
        : named
          ? TRY_AGAIN.stepShort
          : TRY_AGAIN.byHand(cut(open)),
      unfiled > 0 ? TRY_AGAIN.unfiled(unfiled) : null,
    ])
  }
  return joined([
    named ? TRY_AGAIN.notAll : TRY_AGAIN.open(cut(open)),
    place && !place.fixingEnabled ? TRY_AGAIN.notSetUp(place.fullName) : null,
    filed.length > 0 ? TRY_AGAIN.mayBeFiled(filed) : null,
    unfiled > 0 ? TRY_AGAIN.unfiled(unfiled) : null,
  ])
}

const NEEDS = TRY_AGAIN.needs("\0", "").split("\0")[0]!

/** Whether all that is asked is what becomes of a change that is not filed. */
export const asksToFile = ({ reasoning }: Pick<Verdict, "reasoning">) =>
  reasoning.startsWith(NEEDS)

const BY_HAND = TRY_AGAIN.byHand("")

/** Whether it asks if a step is done that only a person can do. */
export const asksStep = ({ reasoning }: Pick<Verdict, "reasoning">) =>
  reasoning.startsWith(BY_HAND)

/**
 * A fix is merged and does not solve all of its issue: a person decides about
 * the rest. The yes to the first fix does not count for more, so nothing starts
 * by itself. Where only a change elsewhere is missing, another fix here would do
 * the same again: a person files that one, which closes this issue, or closes it
 * without (`fix/unfiled.ts`). Where only a person can do what is left, no fix is
 * suggested: they are shown the steps and say that it is done, which closes the
 * issue, or leave it, which puts it on hold. With the issue's lock.
 */
export async function askAboutRest(
  db: Db,
  run: FixRun,
  rest: Rest,
  now = new Date(),
): Promise<void> {
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: run.issueId },
    include: { reports: { orderBy: { createdAt: "asc" }, take: 1 } },
  })
  if (rest.open && rest.byHand) {
    const left = nameOfRest(rest.open)
    await putQuestion(db, issue.id, {
      recommended: { kind: "close", reason: "fixed" },
      reasoning: restWords(rest),
      ask: cutAsk({
        summary: aboutIssue(issue),
        why: restWords(rest, true, left !== null),
        question: left ? TRY_AGAIN.stepNamed(left) : TRY_AGAIN.stepDone,
        recommended: { action: "close_fixed" },
        options: [{ action: "hold" }],
      }),
      trustedName: run.trustedName,
      createdAt: now,
    })
    return
  }
  // Where it belongs, not where the last part was: that one is done.
  const at = rest.place?.id ?? run.repoId
  const move = rest.place && (await movesTo(db, issue, at))
  const repo = await db.repo.findFirst({
    where: {
      id: at,
      fixingEnabled: true,
      ...(move ? {} : usedBy(issue.appId)),
    },
  })
  // Where it moves, that is the question.
  const name = rest.open && repo && !move ? nameOfRest(rest.open) : null
  const where = rest.place && shortRepo(rest.place.fullName)
  const [recommended, action, question]: [Decision, AskAction, string] =
    !rest.open
      ? [
          { kind: "close", reason: "fixed" },
          "close_fixed",
          QUESTION.close_fixed,
        ]
      : repo
        ? [
            {
              kind: "fix",
              repoId: repo.id,
              ...(move || run.trustedName || run.strategy === "pr"
                ? { delivery: "pr" as const }
                : {}),
              // Another one starts with what its own setup gives it.
              ...(rest.place ? {} : suggestReads(readsOf(run.reads))),
            },
            "fix",
            move
              ? QUESTION.move(move.app)
              : name
                ? TRY_AGAIN.restNamed(name, where)
                : where
                  ? TRY_AGAIN.restIn(where)
                  : TRY_AGAIN.rest,
          ]
        : [{ kind: "hold" }, "hold", CARD.question.hold]
  await putQuestion(db, issue.id, {
    recommended,
    reasoning: restWords(rest),
    ask: cutAsk({
      summary: aboutIssue(issue),
      why: restWords(rest, true, name !== null),
      question,
      recommended: { action },
      options: [],
    }),
    trustedName: run.trustedName,
    createdAt: now,
  })
}

/** With the issue's lock, for an open issue. */
export async function askToTryAgain(
  db: Db,
  issueId: string,
  run: FixRun | null,
  now = new Date(),
  /** A person opened the issue again: that is why, not how the run ended. */
  reopened = false,
): Promise<void> {
  const repoId = run?.repoId
  const repo =
    repoId &&
    (await db.repo.findFirst({ where: { id: repoId, fixingEnabled: true } }))
  const reads =
    run && FINAL_STATES.includes(run.state) ? readsOf(run.reads) : []
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: issueId },
    include: { reports: { orderBy: { createdAt: "asc" }, take: 1 } },
  })
  // Opened again since the merge: that is what a person has to hear.
  const since = issue.openedAt && run?.finishedAt
  if (run && !reopened && !(since && run.finishedAt! <= issue.openedAt!)) {
    const rest = await restOf(db, run)
    if (rest) return askAboutRest(db, run, rest, now)
  }
  const why = whyOf(reopened ? null : run)
  // Nothing here is a model's to say: the card is whole at once.
  const ask: Ask = cutAsk({
    summary: aboutIssue(issue),
    why: oneLine(why, 400),
    question: repo ? TRY_AGAIN.question : CARD.question.hold,
    recommended: { action: repo ? "fix" : "hold" },
    options: [],
  })
  await putQuestion(db, issueId, {
    recommended: repo
      ? {
          kind: "fix",
          repoId: repo.id,
          // A trusted request never merges by itself after a person's yes.
          ...(run?.trustedName || run?.strategy === "pr"
            ? { delivery: "pr" as const }
            : {}),
          ...(reads.length > 0 ? { reads: asReads(reads) } : {}),
        }
      : { kind: "hold" },
    reasoning: why,
    ask,
    trustedName: run?.trustedName ?? null,
    createdAt: now,
  })
}
