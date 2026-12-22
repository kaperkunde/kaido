import type { CloseReason, VerdictKind } from "@/lib/generated/prisma/enums"

import { Pill, type Tone } from "./pill"

export type VerdictChipProps = {
  kind: VerdictKind
  /** fix: the repository's short name. */
  repo?: string | null
  /** duplicate: the other issue's number. */
  duplicateOf?: number | null
  closeReason?: CloseReason | null
}

const TONES: Record<VerdictKind, Tone> = {
  fix: "primary",
  ask: "warning",
  close: "neutral",
  duplicate: "neutral",
  hold: "neutral",
  human_review: "warning",
}

export function verdictLabel({
  kind,
  repo,
  duplicateOf,
  closeReason,
}: VerdictChipProps): string {
  switch (kind) {
    case "fix":
      return repo ? `fix → ${repo}` : "fix"
    case "close":
      return closeReason ? `close · ${closeReason}` : "close"
    case "duplicate":
      return duplicateOf ? `duplicate of #${duplicateOf}` : "duplicate"
    case "human_review":
      return "human review"
    default:
      return kind
  }
}

export function VerdictChip(props: VerdictChipProps) {
  const tone = props.closeReason === "spam" ? "danger" : TONES[props.kind]
  return <Pill tone={tone}>{verdictLabel(props)}</Pill>
}
