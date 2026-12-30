import {
  askDraftSchema,
  type Ask,
  type AskAction,
} from "@/lib/core/contracts/ask"
import { questionProblem } from "@/lib/core/cards/words"
import { cutAsk } from "@/lib/core/fix/ask"
import { PULL_ASK } from "@/lib/strings/pulls"

import type { Step } from "./hold"
import { withoutRepeats } from "./know"

/**
 * What a person is asked about a pull request that waits for them: the same
 * form as for an issue. A session's own words come first, and Kaido has words
 * of its own for the rest, so it is always whole. What is recommended is the
 * answer to the question, and can be done: the card makes it the main button. A
 * session's question that has no such answer now, as with a merge while checks
 * fail, gives way to Kaido's.
 */
export function pullAsk(pull: {
  protectedReview?: boolean
  title: string
  /** What the session that stopped here filled in. Untrusted. */
  form: unknown
  /** What it changes for people, where somebody said so. */
  change: string | null
  /** What else is needed to decide, the most important first. */
  know: string[]
  /** The names of the checks that fail. */
  failing: string[]
  verdict: string | null
  /** What has to happen outside the code before the merge. */
  step: Step | null
  close: boolean
  /** Its checks fail or it has conflicts. */
  red: boolean
  /** Its checks have passed, and nothing conflicts. */
  green: boolean
  /** The opinion found something in the code to put right first. */
  toFix: boolean
  /** The bot that opened it gave it up: it is only closed. */
  dropped: boolean
  fixable: boolean
  /** The fixer has worked on it before. */
  hadFixer: boolean
  /** A merge was asked for, and something outside the code stops it. */
  stuck: boolean
  /** A fix run of Kaido's asks something itself. */
  fixerAsks: boolean
}): Ask {
  const read = askDraftSchema.partial().safeParse(pull.form ?? {})
  const given = read.success ? read.data : {}
  const verdict = pull.verdict ?? (pull.step ? "step" : null)
  const can: Partial<Record<AskAction, boolean>> = {
    merge: !pull.red && !pull.dropped,
    // The fixer merges what it put right, and a step comes before the merge.
    fix: pull.fixable && verdict !== "step" && (pull.red || pull.toFix),
    close_pull_request: true,
  }
  const asked = given.recommended?.action
  // Whether the step is done is asked before anything else.
  const step =
    verdict === "step" && !pull.fixerAsks && !pull.stuck ? pull.step : null
  const stands =
    asked !== undefined &&
    !step &&
    !pull.fixerAsks &&
    (pull.stuck ? asked === "fix" : can[asked] === true)
  const form = stands ? given : {}
  const [action, words]: [AskAction, keyof typeof PULL_ASK.question] =
    pull.fixerAsks
      ? ["hold", "fixer"]
      : pull.stuck
        ? ["fix", "retry"]
        : verdict === "close" || (!verdict && pull.close)
          ? ["close_pull_request", "close_pull_request"]
          : verdict === "step"
            ? ["hold", "hold"]
            : verdict === "fix" || !can.merge
              ? can.fix
                ? ["fix", "fix"]
                : ["hold", "hold"]
              : ["merge", "merge"]
  const about = step && stepAsked(step, asked === "merge" ? given : {})
  const recommended = form.recommended ?? {
    action,
    ...(action === "hold" ? { then: PULL_ASK.hold } : {}),
    ...(words === "retry"
      ? { then: pull.green ? PULL_ASK.retryGreen : PULL_ASK.retry }
      : {}),
  }
  // A session that only recommends gets the question that goes with it.
  const asks =
    stands && !pull.stuck && asked in PULL_ASK.question
      ? (asked as keyof typeof PULL_ASK.question)
      : words
  const others = (["merge", "fix", "close_pull_request"] as const)
    .filter((one) => can[one])
    .map((action) => ({ action }))
  const told = given.summary ?? pull.change
  const own = [about?.told, form.why].filter((one) => one != null)
  const why = [
    ...own,
    ...withoutRepeats(pull.know, [told ?? "", ...own], pull.failing),
  ]
    .filter(Boolean)
    .join(" ")
    .trim()
  return cutAsk({
    // With nothing more to say it is the title, which the card has already.
    summary: told || pull.title,
    question:
      about?.question ??
      form.question ??
      (asks === "merge" && pull.protectedReview
        ? PULL_ASK.protectedMerge
        : PULL_ASK.question[
            asks === "fix" && !pull.hadFixer ? "fixFirst" : asks
          ]),
    ...(why ? { why } : {}),
    ...(form.done ? { done: form.done } : {}),
    recommended,
    options:
      pull.stuck || pull.fixerAsks
        ? []
        : (form.options ?? others).filter(
            (one) => can[one.action] && one.action !== recommended.action,
          ),
  })
}

/** Whether the step is done, and the step itself where the question lacks it. */
function stepAsked(
  { text, question, more }: Step,
  /** The session that looked at this commit asked it. */
  given: { question?: string },
): { question: string; told: string | null } {
  const written = [question, given.question].find(
    (one) => one && !questionProblem(one),
  )
  if (written) return { question: written, told: more }
  const named = PULL_ASK.step(text)
  return text && !questionProblem(named)
    ? { question: named, told: null }
    : { question: PULL_ASK.thatStep, told: text || null }
}
