import { ButtonLink } from "@kaperkunde/ui/button"

import { TARGET } from "@/components/review/target"
import { paths } from "@/lib/core/urls"
import { PULLS } from "@/lib/strings/pulls"

/** In the address, as `paths.pullsNeedingYou` has it. */
export const NEEDS = { name: "needs", you: "you" } as const

export const onlyNeedsYou = (
  params: Record<string, string | string[] | undefined>,
) => params[NEEDS.name] === NEEDS.you

/** Shows only what waits for a person, and all again. `query`: what to keep. */
export function NeedsYouToggle({
  only,
  count,
  query = {},
}: {
  only: boolean
  count: number
  query?: Record<string, string>
}) {
  const to = new URLSearchParams({
    ...query,
    ...(only ? {} : { [NEEDS.name]: NEEDS.you }),
  }).toString()
  return (
    <ButtonLink
      href={to ? `${paths.pullRequests()}?${to}` : paths.pullRequests()}
      variant="outline"
      className={TARGET}
    >
      {only ? PULLS.showAll : PULLS.needYou(count)}
    </ButtonLink>
  )
}
