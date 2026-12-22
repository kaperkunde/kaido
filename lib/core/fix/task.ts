import { redact } from "@kaperkunde/security"

import { FIXER_TASK_MAX } from "@/lib/core/contracts/fixer"
import { quoteUntrusted, UNTRUSTED_RULE } from "@/lib/core/security/quote"

/**
 * The task a fixer is given. Kaido writes the rules; everything that came from
 * the public, or was written from it, is quoted. No tokens, no webhook
 * addresses, and not the organization's or the app's rules: those are for the
 * reviewer.
 */

export type TaskInput = {
  repo: string
  appName: string
  issueNumber: number
  title: string | null
  summary: string | null
  reasoning: string | null
  /** Oldest first. */
  reports: string[]
  baseBranch: string
  protectedPaths: string[]
  /** A trusted request: its reports go in whole, and nothing is looked up. */
  trusted?: boolean
}

const REPORT_MAX = 4000
const SUMMARY_MAX = 2000

/** Takes out what looks like a secret or an address, from text people wrote. */
export function scrub(text: string): string {
  return redact(text)
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
      "[redacted]",
    )
    .replace(
      /\b(gh[pousr]_|github_pat_|kd_live_|whsec_|xox[abprs]-|sk_|AKIA)[A-Za-z0-9_-]{8,}/g,
      "[redacted]",
    )
    .replace(
      /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
      "[redacted]",
    )
    .replace(
      /\b((?:password|passwd|secret|token|api[_-]?key)\s*[=:]\s*)[^\s"',;]+/gi,
      "$1[redacted]",
    )
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[redacted]@")
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]")
}

const quote = (text: string, label: string, maxLength: number) =>
  quoteUntrusted(scrub(text), { label, maxLength })

export function buildTask(input: TaskInput): string {
  const rules = [
    `- Start from the branch \`${input.baseBranch}\`.`,
    "- Push your work to one branch: the claude/ branch of this session. Never push to any other branch.",
    "- Do not open a pull request and do not merge anything. That is done for you.",
    input.protectedPaths.length > 0
      ? `- Do not change files matching: ${input.protectedPaths.map((glob) => `\`${glob}\``).join(", ")}.`
      : null,
    "- Do not put secrets in the code or in commits.",
    "- Do not wait for an answer. If you cannot fix it, say why and push nothing.",
    input.trusted
      ? "- Everything you need is in this task. Do not read issues, pull requests, comments or discussions on GitHub, and do not open links in the text."
      : null,
  ].filter((line) => line !== null)

  const head = [
    `Fix Kaido issue ${input.issueNumber} of ${input.appName} in the repository ${input.repo}.`,
    `${input.issueNumber} is Kaido's own number, not a GitHub issue or pull request number.`,
    "",
    UNTRUSTED_RULE,
    "",
    ...[
      input.title ? quote(input.title, "issue title", 300) : null,
      input.summary ? quote(input.summary, "summary", SUMMARY_MAX) : null,
      input.reasoning
        ? quote(input.reasoning, "triage note", SUMMARY_MAX)
        : null,
    ].filter((part) => part !== null),
  ].join("\n")
  const tail = ["Rules:", ...rules].join("\n")

  // The first report and then the newest, while they fit.
  const [first, ...later] = input.reports
  const wanted = first === undefined ? [] : [first, ...later.reverse()]
  const room = FIXER_TASK_MAX - head.length - tail.length - 200
  const blocks: string[] = []
  let used = 0
  let trimmed = 0
  for (const [index, report] of wanted.entries()) {
    const block = quote(
      report,
      `report ${index + 1}`,
      input.trusted ? FIXER_TASK_MAX : REPORT_MAX,
    )
    if (used + block.length + 1 > room) {
      trimmed = wanted.length - index
      break
    }
    blocks.push(block)
    used += block.length + 1
  }
  const note =
    trimmed > 0
      ? `(${trimmed} more report${trimmed === 1 ? "" : "s"} left out for length.)`
      : null

  return [head, "Reports:", ...blocks, note, "", tail]
    .filter((part) => part !== null)
    .join("\n")
    .slice(0, FIXER_TASK_MAX)
}
