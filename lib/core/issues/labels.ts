import { decisionSchema, type Decision } from "@/lib/core/contracts/verdict"
import { upTo } from "@/lib/core/fix/cut"
import type {
  CloseReason,
  FixStrategy,
  VerdictKind,
} from "@/lib/generated/prisma/enums"
import { DELIVERY } from "@/lib/strings/fix"
import { HOLD } from "@/lib/strings/review"

const TITLE_MAX = 90

/** The reviewer's title, else the first line of the first report. */
export function issueTitle(
  title: string | null,
  firstReport: string | null | undefined,
): string {
  if (title) return title
  const line = (firstReport ?? "").trim().split("\n")[0]?.trim() ?? ""
  if (!line) return "Untitled"
  return line.length > TITLE_MAX ? `${upTo(line, TITLE_MAX - 1)}…` : line
}

export function shortRepo(fullName: string): string {
  return fullName.slice(fullName.indexOf("/") + 1)
}

/** "fix → web", "close · spam", "duplicate of #7", "hold until #7 is solved". */
export function decisionLabel(input: {
  kind: VerdictKind
  repo?: string | null
  duplicateOf?: number | null
  waitsFor?: number | null
  closeReason?: CloseReason | null
  delivery?: FixStrategy | null
  byRules?: boolean
}): string {
  switch (input.kind) {
    case "fix": {
      const fix = input.repo ? `fix → ${input.repo}` : "fix"
      if (!input.delivery) return fix
      const by = input.byRules ? `, ${DELIVERY.byRules}` : ""
      return `${fix} · ${DELIVERY.label[input.delivery]}${by}`
    }
    case "close":
      return input.closeReason ? `close · ${input.closeReason}` : "close"
    case "duplicate":
      return input.duplicateOf
        ? `duplicate of #${input.duplicateOf}`
        : "duplicate"
    case "hold":
      return input.waitsFor ? HOLD.until(input.waitsFor) : "hold"
    case "human_review":
      return "human review"
    default:
      return input.kind
  }
}

/** A stored recommendation, or null when there is none or it is unreadable. */
export function readRecommended(value: unknown): Decision | null {
  const parsed = decisionSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

/**
 * The label of a decision, with repository ids turned into names. Labels sit in
 * one-line pills, so how a fix lands is only added where the text can wrap.
 */
export function labelOfDecision(
  decision: Decision,
  repos: ReadonlyMap<string, string>,
  { withDelivery = false, byRules = true } = {},
): string {
  return decisionLabel({
    kind: decision.kind,
    repo:
      decision.kind === "fix"
        ? shortRepo(repos.get(decision.repoId) ?? "")
        : null,
    duplicateOf: decision.kind === "duplicate" ? decision.duplicateOf : null,
    waitsFor: decision.kind === "hold" ? decision.waitsFor : null,
    closeReason: decision.kind === "close" ? decision.reason : null,
    delivery:
      withDelivery && decision.kind === "fix" ? decision.delivery : null,
    // Only the reviewer recommends, so a delivery there is the rules', unless
    // the caller knows Kaido chose it.
    byRules,
  })
}
