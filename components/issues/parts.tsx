import { ButtonLink } from "@kaperkunde/ui/button"

import { TARGET } from "@/components/review/target"
import { EmptyState } from "@/components/shared/empty-state"
import { Pill, type Tone } from "@/components/shared/pill"
import { paths } from "@/lib/core/urls"
import { UI } from "@/lib/strings/review"

const TONES: Record<string, Tone> = {
  fix: "primary",
  ask: "warning",
  human_review: "warning",
}

export function VerdictPill({
  verdict,
}: {
  verdict: { kind: string; label: string; suggests: string | null } | null
}) {
  if (!verdict) {
    return <span className="text-muted-foreground">{UI.notDecided}</span>
  }
  return (
    <Pill tone={TONES[verdict.kind] ?? "neutral"}>
      {verdict.suggests ? `suggests ${verdict.suggests}` : verdict.label}
    </Pill>
  )
}

/** Where to begin when there is no organization or app yet. */
export function NoOrganization() {
  return (
    <EmptyState
      title={UI.noOrg}
      action={
        <ButtonLink href={paths.welcome()} className={TARGET}>
          {UI.start}
        </ButtonLink>
      }
    />
  )
}

export function NoApp() {
  return (
    <EmptyState
      title={UI.noApp}
      action={
        <ButtonLink href={paths.newApp()} className={TARGET}>
          {UI.addApp}
        </ButtonLink>
      }
    />
  )
}
