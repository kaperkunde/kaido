import Link from "next/link"

import { Pill, type Tone } from "@/components/shared/pill"
import { paths } from "@/lib/core/urls"
import { FIXER } from "@/lib/strings/fix"

export const FIXER_TONE = {
  not_configured: "neutral",
  unreachable: "danger",
  signed_out: "warning",
  ready: "success",
} as const satisfies Record<keyof typeof FIXER.state, Tone>

/** Whether fixes can run now, with the way to Settings when they cannot. */
export function FixerLine({
  fixer,
}: {
  fixer: { state: keyof typeof FIXER.state; detail: string | null }
}) {
  return (
    <p className="mt-2 flex flex-wrap items-center gap-2">
      <Pill tone={FIXER_TONE[fixer.state]}>{FIXER.state[fixer.state]}</Pill>
      {fixer.state !== "ready" && (
        <Link
          href={paths.settings("fixer")}
          className="text-primary inline-flex min-h-11 items-center text-sm font-medium hover:underline"
        >
          {FIXER.manage}
        </Link>
      )}
    </p>
  )
}
