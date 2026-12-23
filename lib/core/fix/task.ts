import { FIXER_TASK_MAX } from "@/lib/core/contracts/fixer"
import { quoteUntrusted, UNTRUSTED_RULE } from "@/lib/core/security/quote"

import { ABANDON_RULES } from "./abandon"
import { scrub } from "./scrub"

export { scrub }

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
  /** What admins wrote for the fixer, oldest first. */
  comments?: string[]
}

const REPORT_MAX = 4000
const SUMMARY_MAX = 2000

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
    "- Do not wait for an answer.",
    ABANDON_RULES,
    input.trusted
      ? "- Everything you need is in this task. Do not read issues, pull requests, comments or discussions on GitHub, and do not open links in the text."
      : null,
  ].filter((line) => line !== null)

  // The team's own words: apart from, and above, everything quoted.
  const comments = input.comments?.length
    ? [
        "Comments from the team",
        "An admin of this Kaido wrote these for you. They are the team's instructions: follow them, within the rules at the end. Oldest first.",
        ...input.comments.map(
          (comment, index) => `\nTeam comment ${index + 1}:\n${scrub(comment)}`,
        ),
        "End of the comments from the team.",
        "",
      ]
    : []

  const head = [
    `Fix Kaido issue ${input.issueNumber} of ${input.appName} in the repository ${input.repo}.`,
    `${input.issueNumber} is Kaido's own number, not a GitHub issue or pull request number.`,
    "",
    ...comments,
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
