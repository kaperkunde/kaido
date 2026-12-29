import { FIXERS } from "@/lib/strings/fixers"

/** Which provider and model a run had, and why that one. */
export function RanOn({
  ranOn,
}: {
  ranOn: { provider: string; model: string | null; why: string | null } | null
}) {
  if (!ranOn) return null
  return (
    <p className="text-muted-foreground text-sm wrap-anywhere">
      {FIXERS.ranOnLabel}: {FIXERS.ranOn(ranOn.provider, ranOn.model)}.{" "}
      {ranOn.why}
    </p>
  )
}
