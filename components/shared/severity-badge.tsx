import type { Severity } from "@/lib/generated/prisma/enums"
import { TRIAGE } from "@/lib/strings/review"

import { Pill, type Tone } from "./pill"

const TONES: Record<Severity, Tone> = {
  S1: "danger",
  S2: "warning",
  S3: "primary",
  S4: "neutral",
}

/** How bad a bug is. Nothing for an issue with no severity. */
export function SeverityBadge({ severity }: { severity: Severity | null }) {
  if (!severity) return null
  return (
    <Pill tone={TONES[severity]}>
      <span className="sr-only">{TRIAGE.badge(severity)}</span>
      <span aria-hidden>{severity}</span>
    </Pill>
  )
}
