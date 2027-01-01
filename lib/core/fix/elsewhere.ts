import type { FixRun } from "@/lib/generated/prisma/client"
import { firstSentences } from "@/lib/core/cards/words"
import { ABANDON } from "@/lib/strings/fix"
import { FIXERS } from "@/lib/strings/fixers"

import { oneLine } from "./cut"
import { fixerIdOf } from "./fixer"
import { PUSHED } from "./returns"
import { scrub } from "./scrub"
import { STARTED } from "./states"
import { timelineOf, type EndedEmpty } from "./store"

/**
 * Sessions that ended with nothing: no push, no question and no reason. After
 * a few at one provider the run goes on at another one. The timeline holds
 * them, and what a person who tried it again said about where. One that was cut
 * short goes to another provider at once, where there is one.
 */

/** So many at one provider, then the next one gets the run. */
export const EMPTY_MAX = 2

/** This session, as one that ended with nothing. `text`: its last words. */
export const endedEmpty = (
  run: Pick<FixRun, "fixerId" | "fixerName" | "step">,
  text: string | undefined,
): EndedEmpty => ({
  provider: fixerIdOf(run),
  name: run.fixerName ?? FIXERS.install,
  step: run.step,
  said: (text && oneLine(scrub(oneLine(text, 4000)), 300)) || null,
})

type OfRun = Pick<FixRun, "timeline" | "step">

/** In a row: a push, a question or another try by a person starts anew. */
export function emptyOf(run: OfRun): EndedEmpty[] {
  const entries = timelineOf(run)
  const since = entries.findLastIndex(
    ({ event, again }) =>
      again !== undefined || event === PUSHED || event === ABANDON.asked,
  )
  return entries
    .slice(since + 1)
    .flatMap(({ ended }) => (ended?.step === run.step ? [ended] : []))
}

/** Each provider once, the one that ended last at the end. */
const inOrder = (ended: EndedEmpty[]) =>
  [...new Set(ended.map(({ provider }) => provider).toReversed())].toReversed()

const countAt = (ended: EndedEmpty[], id: string) =>
  ended.filter(({ provider }) => provider === id).length

/** The providers that had all their tries. */
export const spentIn = (ended: EndedEmpty[]): string[] =>
  inOrder(ended).filter((id) => countAt(ended, id) >= EMPTY_MAX)

/** The branch with what a session that was cut short had pushed. */
export const leftByCut = (run: OfRun): string | null =>
  emptyOf(run).findLast(({ cut }) => cut)?.cut?.branch ?? null

/**
 * The session of a pull request's run that was cut short, for the one that
 * follows it: where it was, and what it had pushed.
 */
export function cutBefore(
  run: Pick<FixRun, "timeline">,
): (EndedEmpty & { branch: string | null }) | null {
  const entries = timelineOf(run)
  const ended = entries
    .slice(entries.findLastIndex(({ event }) => event === STARTED) + 1)
    .findLast((entry) => entry.ended?.cut)?.ended
  return ended ? { ...ended, branch: ended.cut!.branch } : null
}

/** Where a new session of the run may go, beside what holds for every run. */
export type Places = {
  /** They get no session of it. */
  spent: string[]
  /** A person named it: it goes first. */
  named: string | null
  /** That try has had no session yet: it waits for the one that was named. */
  holdsOut: boolean
  /**
   * They failed before a person tried again, or a session was cut short there:
   * they go last, in this order.
   */
  last: string[]
}

export const ANYWHERE: Places = {
  spent: [],
  named: null,
  holdsOut: false,
  last: [],
}

/** For a pull request's run, whose tries are counted on the run itself. */
export function pullPlaces(run: Pick<FixRun, "timeline">): Places {
  const cut = cutBefore(run)
  return { ...ANYWHERE, last: cut ? [cut.provider] : [] }
}

export function placesOf(run: OfRun): Places {
  const entries = timelineOf(run)
  const at = entries.findLastIndex((entry) => entry.again)
  const again = entries[at]?.again
  const ended = emptyOf(run)
  const cut = inOrder(ended.filter((one) => one.cut))
  const named = again?.provider ?? null
  return {
    spent: spentIn(ended),
    named: named !== null && cut.includes(named) ? null : named,
    holdsOut:
      Boolean(again?.provider) &&
      !entries.slice(at + 1).some(({ event }) => event === STARTED),
    last: [...(again?.last ?? []).filter((id) => !cut.includes(id)), ...cut],
  }
}

/** Those that failed at it so far, for when it is tried again. */
export function failedAt(run: OfRun): string[] {
  const now = inOrder(emptyOf(run))
  return [...placesOf(run).last.filter((id) => !now.includes(id)), ...now]
}

/** Which provider, and how often. */
const whoEnded = (ended: EndedEmpty[]) =>
  FIXERS.endedEmpty(
    inOrder(ended).map((id) => ({
      name: ended.findLast(({ provider }) => provider === id)!.name,
      count: countAt(ended, id),
    })),
  )

/** The rest of the providers cannot take it, for `reason`. */
export const whyNoneLeft = (ended: EndedEmpty[], reason: string): string =>
  `${whoEnded(ended)} ${reason}`

/** Which provider, how often, and what its last session said. */
export function whyEmpty(ended: EndedEmpty[], reason: string): string {
  const said = ended.at(-1)?.said
  return [
    whoEnded(ended),
    // One sentence: a card has room for no more.
    said ? FIXERS.lastSaid(firstSentences(said, 1)) : reason,
  ].join(" ")
}
