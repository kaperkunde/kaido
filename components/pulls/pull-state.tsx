import { Pill, type Tone } from "@/components/shared/pill"
import type { PullRunState, PullVerdict } from "@/lib/generated/prisma/enums"
import { LIMIT } from "@/lib/strings/fix"
import { JUDGE, OPINION, PULL_RUN } from "@/lib/strings/pulls"

import type { PullRow } from "@/lib/core/pulls/list"

const TONES: Record<PullRunState, Tone> = {
  queued: "neutral",
  starting: "primary",
  running: "primary",
  blocked: "warning",
  checking: "warning",
  merging: "primary",
  merged: "success",
  closed: "neutral",
  passed: "success",
  stopped: "warning",
  failed: "danger",
  cancelled: "neutral",
}

const VERDICT_TONES: Record<PullVerdict, Tone> = {
  merge: "success",
  fix: "primary",
  close: "neutral",
  person: "warning",
  step: "warning",
}

/** Why there is no opinion to show. */
export const noOpinion = ({ state }: NonNullable<PullRow["opinion"]>) =>
  state === "failed"
    ? OPINION.failed
    : state === "paused"
      ? OPINION.paused
      : OPINION.looking

/** What it was judged to need, and why: a session's words, as plain text. */
export function Judged({
  verdict,
  reason,
}: {
  verdict: PullVerdict
  reason: string
}) {
  return (
    <p className="flex flex-wrap items-center gap-2">
      <Pill tone={VERDICT_TONES[verdict]}>{JUDGE.verdict[verdict]}</Pill>
      <bdi className="min-w-0 text-sm wrap-anywhere">{reason}</bdi>
    </p>
  )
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
