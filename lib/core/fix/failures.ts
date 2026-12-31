import { createHash } from "node:crypto"

import { z } from "zod"

import type { ForgeAdapter, ForgeCheckRun } from "@/lib/core/contracts/forge"
import { quoteUntrusted } from "@/lib/core/security/quote"
import { BATCH } from "@/lib/strings/batches"

import { upTo } from "./cut"
import { scrub } from "./scrub"

/**
 * What failed checks say, and whether a fixer gets another try. For fixes of
 * issues and for fixes on pull requests. No database: the caller keeps the
 * failures, oldest first, and hands them over.
 */

const counted = z.object({ failed: z.number(), ran: z.number() })
/** How a check did in all tests of a batch (lib/core/batches/history.ts). */
export const seenInBatch = z.object({
  with: counted,
  without: counted,
  /** It fails again and again with the change, and only passed without it. */
  repeats: z.boolean(),
  /** Where it failed before. */
  links: z.array(z.string()),
})
export type SeenInBatch = z.output<typeof seenInBatch>

/** One check that failed. Everything in it is somebody else's text. */
export type FailedCheck = {
  name: string
  url: string | null
  /** The job and step that failed, where the forge says. */
  step: string | null
  /** The first lines of what it said. */
  error: string | null
  /** Where it failed in a batch. */
  seen?: SeenInBatch
}

export type Failure = {
  checks: FailedCheck[]
  /** What the fixer said it did about it. */
  tried?: string | null
  /** It was gone after that: what fails now is something new. */
  solved?: boolean
}

/** Failures in all after which a person gets it, however they differ. */
export const FAILURES_MAX = 6
/** As many failed checks are kept, and that much of what each said. */
const CHECKS_MAX = 10
const LINKS_MAX = 5
const ERROR_LINES = 12
const LINE_MAX = 200
/** Room in a session's message for everything that failed before. */
const EARLIER_MAX = 6000

const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029]+/gu
/** A terminal's colours. */
const COLOURS = /\u001B\[[0-9;]*[A-Za-z]/g

const lines = (text: string) =>
  text
    .replace(COLOURS, "")
    .split(/\r?\n/)
    .map((line) => line.replace(HIDDEN, " ").replace(/ +/g, " ").trim())
    .filter(Boolean)

const line = (text: string, max: number) =>
  upTo(scrub(lines(text).join(" ")), max)

/** Asks the forge why each failed. One it cannot say is kept by its name. */
export async function readFailures(
  forge: Pick<ForgeAdapter, "describeFailure">,
  repo: string,
  failing: (ForgeCheckRun & { seen?: SeenInBatch })[],
): Promise<FailedCheck[]> {
  return Promise.all(
    failing.slice(0, CHECKS_MAX).map(async ({ name, url, suiteId, seen }) => {
      const why = suiteId
        ? await forge.describeFailure(repo, suiteId, name)
        : null
      const error =
        why?.ok && why.output
          ? // By whole lines: a cut that moves would make two of one error.
            lines(scrub(why.output))
              .slice(0, ERROR_LINES)
              .map((row) => upTo(row, LINE_MAX))
              .join("\n")
          : null
      return {
        name: line(name, 100),
        url: url ? line(url, 300) : null,
        step: why?.ok && why.step ? line(why.step, 200) : null,
        error,
        ...(seen
          ? {
              seen: {
                ...seen,
                links: seen.links
                  .slice(0, LINKS_MAX)
                  .map((url) => line(url, 300)),
              },
            }
          : {}),
      }
    }),
  )
}

/** An error without what differs between two runs of the same failure. */
function sameEachTime(error: string): string {
  return lines(error)
    .join("\n")
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, "<url>")
    .replace(/(\/private)?\/(tmp|var\/folders)\/[^\s:'")]+/g, "<tmp>")
    .replace(/\b\d{4}-\d\d-\d\d([t ][\d:.]+(z|[+-]\d\d:?\d\d)?)?/g, "<time>")
    .replace(/\b\d{1,2}:\d\d:\d\d([.,]\d+)?/g, "<time>")
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/g, "<id>")
    .replace(/\b(?=[a-f]*\d)[0-9a-f]{7,64}\b/g, "<id>")
    .replace(/\b\d+([.,]\d+)?\s?(ms|s|m|sec|seconds?|minutes?)\b/g, "<took>")
    .replace(/:\d+(:\d+)?/g, ":<line>")
    .replace(/\bline \d+/g, "line <line>")
    .replace(/[ \t]+/g, " ")
}

/**
 * The same for two failures with the same reason: check, step and error. One
 * check can run lint and the tests, so its name alone does not say. Where one
 * repeats in a batch, the others there failed by chance and do not count.
 */
export function failureKey(checks: FailedCheck[]): string {
  const again = checks.filter(({ seen }) => seen?.repeats)
  const parts = (again.length > 0 ? again : checks).map(
    ({ name, step, error }) =>
      JSON.stringify([name, step, error && sameEachTime(error)]),
  )
  return createHash("sha256")
    .update([...new Set(parts)].sort().join("\n"))
    .digest("hex")
    .slice(0, 16)
}

/**
 * Whether the fixer gets another try, by the keys of all failures, oldest
 * first and with the newest. Not when the last two are the same: its fix did
 * nothing about it, so something else may be in the way.
 */
export function mayRetry(keys: string[]): boolean {
  if (keys.length >= FAILURES_MAX) return false
  return keys.length < 2 || keys.at(-1) !== keys.at(-2)
}

const described = ({ name, url, step, error, seen }: FailedCheck) =>
  [
    [name, step && `step: ${step}`, url].filter(Boolean).join(" · "),
    ...(seen
      ? [
          [BATCH.seen(seen), ...seen.links.map((url) => `also ${url}`)].join(
            " · ",
          ),
        ]
      : []),
    ...(error ? [error] : []),
  ].join("\n")

/** What failed now, for a prompt: quoted. */
export function currentFailure({ checks }: Failure): string {
  return quoteUntrusted(checks.map(described).join("\n\n"), {
    label: "failed checks",
    maxLength: EARLIER_MAX,
  })
}

/**
 * What failed before and what was done about it, for a prompt: quoted, oldest
 * first. The newest are kept where they do not all fit. Null without any.
 */
export function earlierFailures(failures: Failure[]): string | null {
  const kept: string[] = []
  let room = EARLIER_MAX
  for (const [index, failure] of [...failures.entries()].reverse()) {
    const text = [
      `Failure ${index + 1}`,
      ...failure.checks.map(described),
      ...(failure.tried ? [`Tried: ${line(failure.tried, 1000)}`] : []),
      ...(failure.solved ? ["That solved it."] : []),
    ].join("\n")
    if (kept.length > 0 && text.length > room) break
    kept.unshift(text)
    room -= text.length
  }
  if (kept.length === 0) return null
  return quoteUntrusted(kept.join("\n\n"), {
    label: "earlier failures",
    maxLength: EARLIER_MAX,
  })
}
