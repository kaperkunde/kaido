import {
  askDraftSchema,
  type Ask,
  type AskAction,
} from "@/lib/core/contracts/ask"
import { upTo } from "@/lib/core/fix/cut"
import { PULL_ASK } from "@/lib/strings/pulls"

/**
 * What a person is asked about a pull request that waits for them: the same
 * form as for an issue. A session's own words come first, the opinion's next,
 * and Kaido has words of its own for the rest, so it is always whole. What is
 * recommended is the answer to the question, and can be done: the card makes it
 * the main button. A session's question that has no such answer now, as with a
 * merge while checks fail, gives way to Kaido's.
 */
export function pullAsk(pull: {
  title: string
  /** What the session that stopped here filled in. Untrusted. */
  form: unknown
  opinion: { verdict: string | null; summary: string | null } | null
  hold: string | null
  close: string | null
  /** Its checks fail or it has conflicts. */
  red: boolean
  /** Its checks have passed, and nothing conflicts. */
  green: boolean
  /** Kaido fixes it but leaves the merge to GitHub. */
  onGithub: boolean
  /** The opinion found something in the code to put right first. */
  toFix: boolean
  /** The bot that opened it gave it up: it is only closed. */
  dropped: boolean
  fixable: boolean
  /** A merge was asked for, and something outside the code stops it. */
  stuck: boolean
  /** A fix run of Kaido's asks something itself. */
  fixerAsks: boolean
  waitsFor: string | null
}): Ask {
  const read = askDraftSchema.partial().safeParse(pull.form ?? {})
  const given = read.success ? read.data : {}
  const verdict = pull.opinion?.verdict ?? (pull.hold ? "step" : null)
  const can: Partial<Record<AskAction, boolean>> = {
    merge: !pull.red && !pull.dropped,
    // The fixer merges what it put right, and a step comes before the merge.
    fix: pull.fixable && verdict !== "step" && (pull.red || pull.toFix),
    close_pull_request: true,
  }
  const asked = given.recommended?.action
  const stands =
    asked !== undefined &&
    !pull.fixerAsks &&
    (pull.stuck ? asked === "fix" : can[asked] === true)
  const form = stands ? given : { summary: given.summary }
  const [action, words]: [AskAction, keyof typeof PULL_ASK.question] =
    pull.fixerAsks
      ? ["hold", "fixer"]
      : pull.stuck
        ? ["fix", "retry"]
        : verdict === "close" || (!verdict && pull.close !== null)
          ? ["close_pull_request", "close_pull_request"]
          : verdict === "step"
            ? ["hold", "hold"]
            : verdict === "fix" || !can.merge
              ? can.fix
                ? ["fix", "fix"]
                : ["hold", "hold"]
              : ["merge", "merge"]
  // With nothing more to say it is the title, which the card has already.
  const summary =
    form.summary ?? (pull.opinion?.summary || upTo(pull.title, 400))
  // The words of a hold to close are the opinion's: said once.
  const waits = pull.waitsFor?.endsWith(summary) ? null : pull.waitsFor
  const why = form.why ?? (waits ? upTo(waits, 400) : undefined)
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
  return {
    summary,
    question:
      form.question ??
      (asks === "fix" && pull.onGithub
        ? PULL_ASK.fixOnly
        : PULL_ASK.question[asks]),
    ...(why ? { why } : {}),
    ...(form.done ? { done: form.done } : {}),
    recommended,
    options:
      pull.stuck || pull.fixerAsks
        ? []
        : (form.options ?? others).filter(
            (one) => can[one.action] && one.action !== recommended.action,
          ),
  }
}
