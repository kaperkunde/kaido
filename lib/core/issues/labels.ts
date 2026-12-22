import { decisionSchema, type Decision } from "@/lib/core/contracts/verdict"
import type { CloseReason, VerdictKind } from "@/lib/generated/prisma/enums"

const TITLE_MAX = 90

/** The reviewer's title, else the first line of the first report. */
export function issueTitle(
  title: string | null,
  firstReport: string | null | undefined,
): string {
  if (title) return title
  const line = (firstReport ?? "").trim().split("\n")[0]?.trim() ?? ""
  if (!line) return "Untitled"
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line
}

export function shortRepo(fullName: string): string {
  return fullName.slice(fullName.indexOf("/") + 1)
}

/** "fix → web", "close · spam", "duplicate of #7". */
export function decisionLabel(input: {
  kind: VerdictKind
  repo?: string | null
  duplicateOf?: number | null
  closeReason?: CloseReason | null
}): string {
  switch (input.kind) {
    case "fix":
      return input.repo ? `fix → ${input.repo}` : "fix"
    case "close":
      return input.closeReason ? `close · ${input.closeReason}` : "close"
    case "duplicate":
      return input.duplicateOf
        ? `duplicate of #${input.duplicateOf}`
        : "duplicate"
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

/** The label of a decision, with repository ids turned into names. */
export function labelOfDecision(
  decision: Decision,
  repos: ReadonlyMap<string, string>,
): string {
  return decisionLabel({
    kind: decision.kind,
    repo:
      decision.kind === "fix"
        ? shortRepo(repos.get(decision.repoId) ?? "")
        : null,
    duplicateOf: decision.kind === "duplicate" ? decision.duplicateOf : null,
    closeReason: decision.kind === "close" ? decision.reason : null,
  })
}
