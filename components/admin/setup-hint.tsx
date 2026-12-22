import { ButtonLink } from "@kaperkunde/ui/button"
import type { ReactNode } from "react"

import { EmptyState } from "@/components/shared/empty-state"
import { paths } from "@/lib/core/urls"

/** An empty list that leads into the matching step of the wizard (1 to 6). */
export function SetupHint({
  step,
  title,
  description,
  action = "Set it up",
}: {
  step: 1 | 2 | 3 | 4 | 5 | 6
  title: ReactNode
  description?: ReactNode
  action?: string
}) {
  return (
    <EmptyState
      title={title}
      description={description}
      action={
        <ButtonLink href={`${paths.welcome()}?step=${step}`} size="lg">
          {action}
        </ButtonLink>
      }
    />
  )
}
