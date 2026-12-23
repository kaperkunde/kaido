import { FIXER_TASK_MAX } from "@/lib/core/contracts/fixer"
import { quoteUntrusted, UNTRUSTED_RULE } from "@/lib/core/security/quote"

import { ABANDON_RULES } from "./abandon"
import { REPRODUCE_END_RULES } from "./reproduce"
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
  /** This session writes the failing test and fixes nothing. */
  step?: "reproduce" | "fix"
  /** A failing test to start from, on this branch. */
  test?: { branch: string }
  /** What a session that reproduced, or tried to, wrote. Untrusted. */
  testNote?: string | null
}

const REPORT_MAX = 4000
const SUMMARY_MAX = 2000

const quote = (text: string, label: string, maxLength: number) =>
  quoteUntrusted(scrub(text), { label, maxLength })

/** What to do with the code, ahead of the rules every session has. */
function work(input: TaskInput): string[] {
  if (input.step === "reproduce") {
    return [
      `- Start from the branch \`${input.baseBranch}\`.`,
      "- Write the smallest failing test that proves the bug. Run it and see it fail for the right reason.",
      "- Commit only the test, in a file that holds no product code. Change no product code and fix nothing.",
    ]
  }
  if (input.test) {
    return [
      `- Start from the branch \`${input.test.branch}\`. It holds a failing test that a first session wrote to prove the bug.`,
      "- Run that test first and see it fail. Judge whether it is right. If it is wrong, correct it first, in a commit of its own.",
      "- Then fix the bug until that test and the rest of the tests pass.",
    ]
  }
  return [`- Start from the branch \`${input.baseBranch}\`.`]
}

/** What an earlier session wrote, which is only ever data. */
function earlier(input: TaskInput): string | null {
  if (!input.testNote) return null
  const lead = input.test
    ? "A first session wrote this about its failing test."
    : "A first session tried to reproduce this with a failing test and could not, or its test could not be used. This is what it wrote."
  return `${lead}\n${quote(input.testNote, "reproducer's note", SUMMARY_MAX)}`
}

export function buildTask(input: TaskInput): string {
  const reproducing = input.step === "reproduce"
  const rules = [
    ...work(input),
    "- Push your work to one branch: the claude/ branch of this session. Never push to any other branch.",
    "- Do not open a pull request and do not merge anything. That is done for you.",
    input.protectedPaths.length > 0
      ? `- Do not change files matching: ${input.protectedPaths.map((glob) => `\`${glob}\``).join(", ")}.`
      : null,
    "- Do not put secrets in the code or in commits.",
    "- Do not wait for an answer.",
    ABANDON_RULES,
    reproducing ? REPRODUCE_END_RULES : null,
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
    `${reproducing ? "Reproduce" : "Fix"} Kaido issue ${input.issueNumber} of ${input.appName} in the repository ${input.repo}.`,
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
      earlier(input),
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
