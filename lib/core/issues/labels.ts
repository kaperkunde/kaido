import { decisionSchema, type Decision } from "@/lib/core/contracts/verdict"
import { upTo } from "@/lib/core/fix/cut"
import type {
  CloseReason,
  FixStrategy,
  VerdictKind,
} from "@/lib/generated/prisma/enums"
import { DELIVERY } from "@/lib/strings/fix"
import { HOLD, VERDICT } from "@/lib/strings/review"

const TITLE_MAX = 90

/** The title triage gave it, else the first line of the first report. */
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

/** "fix → web", "close as spam", "duplicate of #7", "hold until #7 is solved". */
export function decisionLabel(input: {
  kind: VerdictKind
  repo?: string | null
  duplicateOf?: number | null
  /** duplicate: the other issue is opened again. */
  reopens?: boolean
  waitsFor?: number | null
  /** hold: `repo` is the short name. */
  waitsForPull?: { repo: string; number: number } | null
  closeReason?: CloseReason | null
  delivery?: FixStrategy | null
  byRules?: boolean
}): string {
  switch (input.kind) {
    case "fix": {
      const fix = VERDICT.fix(input.repo)
      if (!input.delivery) return fix
      const by = input.byRules ? `, ${DELIVERY.byRules}` : ""
      return `${fix} · ${DELIVERY.label[input.delivery]}${by}`
    }
    case "close":
      return input.closeReason
        ? VERDICT.close[input.closeReason]
        : VERDICT.closeAlone
    case "duplicate":
      return VERDICT.duplicate(input.duplicateOf, input.reopens)
    case "hold":
      if (input.waitsForPull) {
        const { repo, number } = input.waitsForPull
        return HOLD.untilPull(repo, number)
      }
      return input.waitsFor ? HOLD.until(input.waitsFor) : VERDICT.hold
    default:
      return VERDICT[input.kind]
  }
}

/** The pull request that a stored hold waits for, as its label takes it. */
export const pullHeldFor = (verdict: {
  waitsForPull: number | null
  waitsForRepo: { fullName: string } | null
}) =>
  verdict.waitsForPull && verdict.waitsForRepo
    ? {
        repo: shortRepo(verdict.waitsForRepo.fullName),
        number: verdict.waitsForPull,
      }
    : null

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
    reopens: decision.kind === "duplicate" && decision.reopen,
    waitsFor: decision.kind === "hold" ? decision.waitsFor : null,
    waitsForPull:
      decision.kind === "hold" && decision.waitsForPull
        ? {
            repo: shortRepo(decision.waitsForPull.repo),
            number: decision.waitsForPull.number,
          }
        : null,
    closeReason: decision.kind === "close" ? decision.reason : null,
    delivery:
      withDelivery && decision.kind === "fix" ? decision.delivery : null,
    // Only the reviewer recommends, so a delivery there is the rules', unless
    // the caller knows Kaido chose it.
    byRules,
  })
}
