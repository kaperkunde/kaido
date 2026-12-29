import { ButtonLink } from "@kaperkunde/ui/button"

import { TARGET } from "@/components/review/target"
import { EmptyState } from "@/components/shared/empty-state"
import { paths } from "@/lib/core/urls"
import { UI } from "@/lib/strings/review"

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
