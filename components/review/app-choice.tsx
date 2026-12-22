"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { useState } from "react"

import { setIssueAppAction } from "@/lib/actions/review"
import { appChoiceCopy } from "@/lib/strings/forge"

import { TARGET } from "./target"
import { useRun } from "./use-run"

export type AppChoiceProps = {
  number: number
  suggested: string | null
  apps: { slug: string; name: string }[]
}

/** The app of an issue from a shared repository, one button each. */
export function AppChoice({ number, suggested, apps }: AppChoiceProps) {
  const { pending, error, run } = useRun()
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap gap-2">
        {apps.map((app) => (
          <Button
            key={app.slug}
            variant={app.slug === suggested ? "default" : "outline"}
            className={TARGET}
            disabled={pending}
            onClick={() =>
              run(() => setIssueAppAction({ number, app: app.slug }))
            }
          >
            {appChoiceCopy.choose(app.name)}
          </Button>
        ))}
      </div>
      <FormError error={error} />
    </div>
  )
}

/** For an issue that went to the wrong app. */
export function MoveToApp({
  number,
  apps,
}: {
  number: number
  apps: { slug: string; name: string }[]
}) {
  const { pending, error, run } = useRun()
  const [chosen, setChosen] = useState("")
  const app = apps.find((row) => row.slug === chosen)?.slug ?? apps[0]?.slug
  if (!app) return null
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap gap-2">
        {apps.length > 1 && (
          <select
            aria-label={appChoiceCopy.move}
            className="border-input bg-field min-h-11 rounded-lg border px-3 md:min-h-9"
            value={app}
            onChange={(event) => setChosen(event.target.value)}
          >
            {apps.map((row) => (
              <option key={row.slug} value={row.slug}>
                {row.name}
              </option>
            ))}
          </select>
        )}
        <Button
          variant="outline"
          className={TARGET}
          disabled={pending}
          onClick={() => run(() => setIssueAppAction({ number, app }))}
        >
          {apps.length > 1
            ? appChoiceCopy.move
            : `${appChoiceCopy.move}: ${apps[0]!.name}`}
        </Button>
      </div>
      <FormError error={error} />
    </div>
  )
}
