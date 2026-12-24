"use client"

import { FormError } from "@kaperkunde/ui/form-status"
import { Switch } from "@kaperkunde/ui/switch"

import { setReviewOnArrivalAction } from "@/lib/actions/review"
import { UI } from "@/lib/strings/review"

import { useRun } from "./use-run"

/** Whether new issues wait for the scheduled review, for the organization. */
export function ArrivalSwitch({ on }: { on: boolean }) {
  const { pending, error, run } = useRun()
  return (
    <div className="flex flex-col gap-1">
      <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3">
        <span className="min-w-0">
          <span className="font-semibold">{UI.onArrival}</span>
          <span className="text-muted-foreground block text-xs">
            {UI.onArrivalHint}
          </span>
        </span>
        <Switch
          checked={on}
          disabled={pending}
          onChange={(event) => {
            const enabled = event.target.checked
            run(() => setReviewOnArrivalAction({ enabled }))
          }}
        />
      </label>
      <FormError error={error} />
    </div>
  )
}
