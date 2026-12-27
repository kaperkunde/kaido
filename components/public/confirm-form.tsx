"use client"

import { IDLE } from "@kaperkunde/next-kit"
import { FormError } from "@kaperkunde/ui/form-status"
import { SubmitButton } from "@kaperkunde/ui/submit-button"
import { useActionState } from "react"

import { confirmLink } from "@/lib/actions/portal"
import { publicStrings as t } from "@/lib/strings/public"

export function ConfirmForm({
  org,
  app,
  token,
  signedInAs,
}: {
  org: string
  app: string
  token: string
  /** Another address than the link's, which confirming would sign in. */
  signedInAs?: string
}) {
  const [state, action] = useActionState(confirmLink, IDLE)
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="org" value={org} />
      <input type="hidden" name="app" value={app} />
      <input type="hidden" name="token" value={token} />
      {signedInAs && (
        <div className="text-left">
          <p className="break-words">
            {t.confirmStays} <strong>{signedInAs}</strong>. {t.confirmStaysWhy}
          </p>
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              name="replaces"
              value={signedInAs}
              className="size-5 shrink-0"
            />
            {t.confirmSwitch}
          </label>
        </div>
      )}
      <FormError error={state.status === "error" ? state.error : null} />
      <SubmitButton size="lg" className="min-h-11">
        {t.confirmButton}
      </SubmitButton>
    </form>
  )
}
