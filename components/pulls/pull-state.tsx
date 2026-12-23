import { Pill, type Tone } from "@/components/shared/pill"
import type { PullRunState, PullVerdict } from "@/lib/generated/prisma/enums"
import { LIMIT } from "@/lib/strings/fix"
import { JUDGE, OPINION, PULL_RUN } from "@/lib/strings/pulls"

import type { PullRow } from "./pull-cards"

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

const OPINION_TONES: Record<keyof typeof OPINION.verdict, Tone> = {
  merge: "success",
  fix: "primary",
  close: "neutral",
  step: "warning",
}

/** What Kaido recommends, and why: the model's words, as plain text. */
export function OpinionLine({
  state,
  verdict,
  summary,
}: NonNullable<PullRow["opinion"]>) {
  if (!verdict) {
    return (
      <p className="text-muted-foreground text-sm">
        {state === "failed"
          ? OPINION.failed
          : state === "paused"
            ? OPINION.paused
            : OPINION.looking}
      </p>
    )
  }
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      {summary && <bdi className="text-sm wrap-anywhere">{summary}</bdi>}
      <p className="flex flex-wrap items-center gap-2 text-sm">
        {OPINION.recommends}
        <Pill tone={OPINION_TONES[verdict]}>{OPINION.verdict[verdict]}</Pill>
      </p>
    </div>
  )
}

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
