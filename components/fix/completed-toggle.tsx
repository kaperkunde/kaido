import { ButtonLink } from "@kaperkunde/ui/button"

import { TARGET } from "@/components/review/target"
import { RUNS } from "@/lib/strings/fix"

/** In the address, as the other filters are: `?completed=hidden`. */
export const COMPLETED = { name: "completed", hidden: "hidden" } as const

export const hidesCompleted = (
  params: Record<string, string | string[] | undefined>,
) => params[COMPLETED.name] === COMPLETED.hidden

/** Hides what is completed, and shows it again. `query`: what else to keep. */
export function CompletedToggle({
  path,
  hidden,
  query = {},
}: {
  path: string
  hidden: boolean
  query?: Record<string, string>
}) {
  const to = new URLSearchParams({
    ...query,
    ...(hidden ? {} : { [COMPLETED.name]: COMPLETED.hidden }),
  }).toString()
  return (
    <ButtonLink
      href={to ? `${path}?${to}` : path}
      variant="outline"
      className={TARGET}
    >
      {hidden ? RUNS.showCompleted : RUNS.hideCompleted}
    </ButtonLink>
  )
}
