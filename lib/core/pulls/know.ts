import type { PullRun } from "@/lib/generated/prisma/client"
import { JUDGE, OPINION, PULL_ASK, PULL_RUN } from "@/lib/strings/pulls"

import { plainWords, type Opinion, type Said } from "./opinion"
import type { StoredPull } from "./snapshot"

/**
 * What a person has to know about a pull request to decide: what it changes,
 * and what speaks for or against it. The words of others are untrusted.
 */

const UNCHECKED = [OPINION.unchecked, OPINION.uncheckedOld]

/** What it changes for people, from whoever said so: the fixer goes first. */
export function changeOf(from: {
  own: string | null
  /** The model's newest, also of an older commit. */
  said: Said | null
  /** What its issue is about. */
  issue: string | null
}): { change: string | null; unchecked: boolean } {
  if (from.own) return { change: from.own, unchecked: false }
  const said = from.said?.summary ?? ""
  const mark = UNCHECKED.find((one) => said.startsWith(one))
  const words = mark ? said.slice(mark.length).trim() : said
  return words
    ? { change: words, unchecked: mark !== undefined }
    : { change: from.issue, unchecked: false }
}

/** Why the fixer did not get it on, where that is what it ended with. */
export function whyFailed(
  run: Pick<PullRun, "state" | "blockedOn" | "outcome" | "note">,
  stuck: boolean,
): string | null {
  if (stuck) return run.blockedOn
  if (run.state !== "failed" && run.state !== "stopped") return null
  const said =
    run.outcome === PULL_RUN.leftAlone || run.outcome === PULL_RUN.nothing
      ? run.note
      : null
  return said ?? run.outcome
}

/** The most important first, as a card has room for only a few. */
export function toKnow({
  pull,
  failed,
  close,
  opinion,
  unchecked,
}: {
  pull: StoredPull & { requiredChecks: string[] }
  failed: string | null
  close: string | null
  opinion: Opinion | null
  unchecked: boolean
}): string[] {
  const red = pull.checks === "failed"
  const said = [
    failed && plainWords(failed, 300),
    close,
    red ? OPINION.failing(pull.failed) : null,
    pull.conflicts ? OPINION.conflicting(pull.base) : null,
    // Why its batch failed: the checks that ran on it alone have passed.
    opinion?.byRule && opinion.verdict === "fix" && !red && !pull.conflicts
      ? opinion.summary
      : null,
    pull.review && JUDGE.review[pull.review],
    pull.rules === "blocked" ? JUDGE.blocked : null,
    pull.checks === "none" ? JUDGE.noChecks : null,
    unchecked ? OPINION.unchecked : null,
    pull.checks === "passed" && !pull.conflicts ? PULL_ASK.passed : null,
  ]
  return said.filter((one) => one !== null && one !== "") as string[]
}
