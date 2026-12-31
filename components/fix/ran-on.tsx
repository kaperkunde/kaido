import { RUNS } from "@/lib/strings/fix"
import { FIXERS } from "@/lib/strings/fixers"

import { ExternalLink } from "./safe-link"

export type RunSession = {
  /** Null where its provider has no page for it, or there is none yet. */
  sessionUrl: string | null
  ranOn: { provider: string } | null
}

/** In a list: the provider of a run's session, as the link to that session. */
export function SessionLink({ sessionUrl, ranOn }: RunSession) {
  if (!sessionUrl?.startsWith("https://")) return <>{ranOn?.provider ?? "—"}</>
  return (
    // Above the link that covers the whole card on a phone.
    <ExternalLink
      href={sessionUrl}
      className="text-primary relative z-10 -my-2.5 inline-flex min-h-11 min-w-11 items-center font-medium wrap-anywhere hover:underline"
    >
      {ranOn ? `${ranOn.provider} ↗` : RUNS.session}
    </ExternalLink>
  )
}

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
