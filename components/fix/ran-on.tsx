import { FIXERS } from "@/lib/strings/fixers"

/** Which provider and model a run had, and why that one. */
export type RunSession = {
  provider: string
  model: string | null
  why: string | null
} | null

export function RanOn({
  ranOn,
  compact = false,
}: {
  ranOn: RunSession
  compact?: boolean
}) {
  if (!ranOn) return null
  if (compact)
    return (
      <span className="text-muted-foreground block text-sm wrap-anywhere">
        {FIXERS.ranOn(ranOn.provider, ranOn.model)}
      </span>
    )
  return (
    <p className="text-muted-foreground text-sm wrap-anywhere">
      {FIXERS.ranOnLabel}: {FIXERS.ranOn(ranOn.provider, ranOn.model)}.{" "}
      {ranOn.why}
    </p>
  )
}
