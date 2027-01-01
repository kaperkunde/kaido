import { Pill, type Tone } from "@/components/shared/pill"
import { JUDGE, OPINION } from "@/lib/strings/pulls"

import type { PullRow } from "@/lib/core/pulls/list"

type Verdict = keyof typeof JUDGE.verdict

const VERDICT_TONES: Record<Verdict, Tone> = {
  merge: "success",
  fix: "primary",
  close: "neutral",
  person: "warning",
  step: "warning",
  wait: "neutral",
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
  verdict: Verdict
  reason: string
}) {
  return (
    <p className="flex flex-wrap items-center gap-2">
      <Pill tone={VERDICT_TONES[verdict]}>{JUDGE.verdict[verdict]}</Pill>
      <bdi className="min-w-0 text-sm wrap-anywhere">{reason}</bdi>
    </p>
  )
}
