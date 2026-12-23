import { Pill, type Tone } from "@/components/shared/pill"
import type { PullRunState } from "@/lib/generated/prisma/enums"
import { LIMIT } from "@/lib/strings/fix"
import { PULL_RUN } from "@/lib/strings/pulls"

const TONES: Record<PullRunState, Tone> = {
  queued: "neutral",
  starting: "primary",
  running: "primary",
  blocked: "warning",
  checking: "warning",
  merging: "primary",
  merged: "success",
  passed: "success",
  stopped: "warning",
  failed: "danger",
  cancelled: "neutral",
  closed: "neutral",
}

export function PullStatePill({
  state,
  outOfUsage,
}: {
  state: PullRunState
  outOfUsage?: boolean
}) {
  if (outOfUsage) return <Pill>{LIMIT.chip}</Pill>
  return <Pill tone={TONES[state]}>{PULL_RUN.state[state]}</Pill>
}
