"use client"

import { FormError } from "@kaperkunde/ui/form-status"
import { SwitchRow } from "@kaperkunde/ui/switch"

import { updateAppSettingsAction } from "@/lib/actions/apps"
import { inputStrings } from "@/lib/strings/admin"

import { useAction } from "./use-action"

const SWITCHES = [
  ["portalEnabled", inputStrings.enabled, undefined],
  ["portalAskEmail", inputStrings.askEmail, undefined],
  ["portalRequireConfirmation", inputStrings.confirm, inputStrings.confirmHint],
  ["portalKeyless", inputStrings.keyless, inputStrings.keylessHint],
] as const

/** Each switch saves as it is turned. */
export function PortalSwitches({
  app,
  values,
}: {
  app: string
  values: Record<(typeof SWITCHES)[number][0], boolean>
}) {
  const { run, pending, error } = useAction(updateAppSettingsAction)
  return (
    <div className="-mx-4 flex flex-col">
      {SWITCHES.map(([name, label, description]) => (
        <SwitchRow
          key={`${name}-${values[name]}`}
          id={name}
          label={label}
          description={description}
          defaultChecked={values[name]}
          disabled={pending}
          onChange={(event) => run({ app, [name]: event.target.checked })}
        />
      ))}
      <FormError error={error?.error} className="px-4" />
    </div>
  )
}
