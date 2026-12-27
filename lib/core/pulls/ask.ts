import {
  askDraftSchema,
  type Ask,
  type AskAction,
} from "@/lib/core/contracts/ask"
import { PULL_ASK } from "@/lib/strings/pulls"

/**
 * What a person is asked about a pull request that waits for them: the same
 * form as for an issue. A session's own words come first, the opinion's next,
 * and Kaido has words of its own for the rest, so it is always whole.
 */
export function pullAsk(pull: {
  title: string
  base: string
  /** What the session that stopped here filled in. Untrusted. */
  form: unknown
  opinion: { verdict: string | null; summary: string | null } | null
  hold: string | null
  close: string | null
  /** It needs work before a merge, and the fixer may do it. */
  red: boolean
  fixable: boolean
  /** A merge was asked for, and something outside the code stops it. */
  stuck: boolean
  /** A fix run of Kaido's asks something itself. */
  fixerAsks: boolean
  waitsFor: string | null
}): Ask {
  const read = askDraftSchema.partial().safeParse(pull.form ?? {})
  const form = read.success ? read.data : {}
  const verdict = pull.opinion?.verdict ?? (pull.hold ? "step" : null)
  const [action, words]: [AskAction, keyof typeof PULL_ASK.question] =
    pull.fixerAsks
      ? ["hold", "fixer"]
      : pull.stuck
        ? ["fix", "retry"]
        : verdict === "close" || (!verdict && pull.close !== null)
          ? ["close_pull_request", "close_pull_request"]
          : verdict === "step"
            ? ["hold", "hold"]
            : verdict === "fix" || pull.red
              ? pull.fixable
                ? ["fix", "fix"]
                : ["hold", "hold"]
              : ["merge", "merge"]
  const why = form.why ?? pull.waitsFor?.slice(0, 400)
  const recommended = form.recommended ?? {
    action,
    ...(action === "hold" ? { then: PULL_ASK.hold } : {}),
    ...(words === "retry" ? { then: PULL_ASK.retry } : {}),
  }
  const others = (["merge", "fix", "close_pull_request"] as const)
    .filter((one) => one !== recommended.action)
    .filter((one) => one !== "fix" || (pull.fixable && pull.red))
    .map((action) => ({ action }))
  return {
    summary:
      form.summary ??
      (pull.opinion?.summary ||
        PULL_ASK.summary(pull.title, pull.base).slice(0, 400)),
    question: form.question ?? PULL_ASK.question[words],
    ...(why ? { why } : {}),
    ...(form.done ? { done: form.done } : {}),
    recommended,
    options: pull.stuck || pull.fixerAsks ? [] : (form.options ?? others),
  }
}
