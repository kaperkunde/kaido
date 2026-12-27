import { Pill, type Tone } from "@/components/shared/pill"
import { isOver } from "@/lib/core/pulls/store"
import type { PullRunState, PullVerdict } from "@/lib/generated/prisma/enums"
import { LIMIT } from "@/lib/strings/fix"
import { JUDGE, OPINION, PULL_RUN, PULLS } from "@/lib/strings/pulls"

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

type Lead = { label: string | null; text: string; advised: boolean }

/**
 * The one line on what is next, and whose move it is. What Kaido recommends
 * leads only where that is what a person can do now. Null for a closed one:
 * why it was closed says it all.
 */
export function leadOf(pull: PullRow): Lead | null {
  const { opinion, hold, fixer, waitsFor } = pull
  if (pull.closed) return null
  if (pull.merged) {
    return { label: null, text: PULL_RUN.state.merged, advised: false }
  }
  const other = { text: waitsFor ?? PULLS.ready, advised: false }
  if (!pull.needsYou) return { label: PULLS.noMove, ...other }
  const label = PULL_RUN.needsYou
  if (fixer?.stuck) return { label, ...other, text: PULL_RUN.putRight }
  const working = pull.fixRun?.working || (fixer && !isOver(fixer.state))
  const verdict = opinion?.verdict ?? (hold ? "step" : null)
  // Something else than Kaido's opinion is still in the way of the merge.
  if (!verdict || working || (verdict === "merge" && !pull.ready)) {
    return { label, ...other }
  }
  return {
    label: OPINION.recommends,
    text: OPINION.lead[verdict],
    advised: true,
  }
}

export function LeadLine({ label, text }: Lead) {
  return (
    <div className="mt-1">
      {label && <p className="text-muted-foreground text-sm">{label}</p>}
      <p className="font-semibold wrap-anywhere">
        <bdi>{text}</bdi>
      </p>
    </div>
  )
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
