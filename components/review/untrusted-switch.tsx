"use client"

import { FormError } from "@kaperkunde/ui/form-status"
import { Switch } from "@kaperkunde/ui/switch"

import { setAskUntrustedAction } from "@/lib/actions/review"
import { UI } from "@/lib/strings/review"

import { useRun } from "./use-run"

/** Whether a stranger's report waits for a person before a fix, for the organization. */
export function UntrustedSwitch({ on }: { on: boolean }) {
  const { pending, error, run } = useRun()
  return (
    <div className="flex flex-col gap-1">
      <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3">
        <span className="min-w-0">
          <span className="font-semibold">{UI.askUntrusted}</span>
          <span className="text-muted-foreground block text-xs">
            {UI.askUntrustedHint}
          </span>
        </span>
        <Switch
          checked={on}
          disabled={pending}
          onChange={(event) => {
            const enabled = event.target.checked
            run(() => setAskUntrustedAction({ enabled }))
          }}
        />
      </label>
      <FormError error={error} />
    </div>
  )
}
