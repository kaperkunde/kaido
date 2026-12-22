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
}: {
  org: string
  app: string
  token: string
}) {
  const [state, action] = useActionState(confirmLink, IDLE)
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="org" value={org} />
      <input type="hidden" name="app" value={app} />
      <input type="hidden" name="token" value={token} />
      <FormError error={state.status === "error" ? state.error : null} />
      <SubmitButton size="lg" className="min-h-11">
        {t.confirmButton}
      </SubmitButton>
    </form>
  )
}
