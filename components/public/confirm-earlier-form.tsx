"use client"

import { IDLE } from "@kaperkunde/next-kit"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { SubmitButton } from "@kaperkunde/ui/submit-button"
import { useActionState } from "react"

import { confirmEarlier } from "@/lib/actions/portal"
import { publicStrings as t } from "@/lib/strings/public"

/** Mails the link for one earlier report to the address signed in with. */
export function ConfirmEarlierForm({ report }: { report: string }) {
  const [state, action] = useActionState(confirmEarlier, IDLE)
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="report" value={report} />
      <FormError error={state.status === "error" ? state.error : null} />
      <FormNote message={state.status === "ok" ? t.unconfirmedMailed : null} />
      <SubmitButton variant="outline" className="min-h-11">
        {t.unconfirmedMail}
      </SubmitButton>
    </form>
  )
}
