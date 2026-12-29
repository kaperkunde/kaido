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

/** Its failing checks and its conflicts, one sentence each. */
export const wrongWith = (
  pull: Pick<StoredPull, "checks" | "failed" | "conflicts" | "base">,
): string[] => [
  ...(pull.checks === "failed" ? [OPINION.failing(pull.failed)] : []),
  ...(pull.conflicts ? [OPINION.conflicting(pull.base)] : []),
]

const PASSED = /\b(?:checks|tests|CI)\b[^.!?;,]*\b(?:pass(?:ed)?|green)\b/i
/** "Once its checks have passed" does not say that they have. */
const NOT_YET =
  /\b(?:once|until|when|if|after|before|unless|not|no|must|should|will)\b|n['’]t\b/i
const FAILS = /\b(?:fail(?:s|ed|ing)?|red)\b/i

const mentions = (text: string, check: string) =>
  text.split(check).some((before, index, parts) => {
    const after = parts[index + 1]
    return (
      after !== undefined && !/[\w-]$/.test(before) && !/^[\w-]/.test(after)
    )
  })

/**
 * Without what somebody said already in words of their own: that the checks
 * passed, or which of them fail. The model, a session and Kaido each say so.
 */
export function withoutRepeats(
  know: string[],
  said: string[],
  /** The checks that fail. */
  failing: string[],
): string[] {
  const kept: string[] = []
  const before = () => [...said, ...kept].join("\n")
  for (const one of know) {
    if (
      one === PULL_ASK.passed &&
      before()
        .split(/[.!?;,]\s|\n/)
        .some((part) => PASSED.test(part) && !NOT_YET.test(part))
    ) {
      continue
    }
    if (
      failing.length > 0 &&
      one === OPINION.failing(failing) &&
      FAILS.test(before()) &&
      failing.every((check) => mentions(before(), check))
    ) {
      continue
    }
    kept.push(one)
  }
  return kept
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
  // What is wrong now is told with the names.
  const again =
    (red && failed === PULL_RUN.stillRed) ||
    (pull.conflicts && failed === PULL_RUN.stillConflicts)
  const said = [
    failed && !again ? plainWords(failed, 300) : null,
    close,
    ...wrongWith(pull),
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
