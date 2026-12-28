"use client"

import { FormError } from "@kaperkunde/ui/form-status"
import { Switch } from "@kaperkunde/ui/switch"

import { setFixFindingsAction } from "@/lib/actions/review"
import { UI } from "@/lib/strings/review"

import { useRun } from "./use-run"

/** Whether what the fixer filed is fixed without a person, for the organization. */
export function FindingsSwitch({ on }: { on: boolean }) {
  const { pending, error, run } = useRun()
  return (
    <div className="flex flex-col gap-1">
      <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3">
        <span className="min-w-0">
          <span className="font-semibold">{UI.fixFindings}</span>
          <span className="text-muted-foreground block text-xs">
            {UI.fixFindingsHint}
          </span>
        </span>
        <Switch
          checked={on}
          disabled={pending}
          onChange={(event) => {
            const enabled = event.target.checked
            run(() => setFixFindingsAction({ enabled }))
          }}
        />
      </label>
      <FormError error={error} />
    </div>
  )
}
