"use client"

import { IDLE } from "@kaperkunde/next-kit"
import { FormError } from "@kaperkunde/ui/form-status"
import { SubmitButton } from "@kaperkunde/ui/submit-button"
import { useActionState } from "react"

import { signInByLink } from "@/lib/actions/portal"
import { publicStrings as t } from "@/lib/strings/public"

export function SignInLinkForm({
  token,
  replaces,
}: {
  token: string
  /** Who is signed out by it, as the page says. */
  replaces?: string
}) {
  const [state, action] = useActionState(signInByLink, IDLE)
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="token" value={token} />
      {replaces && <input type="hidden" name="replaces" value={replaces} />}
      <FormError error={state.status === "error" ? state.error : null} />
      <SubmitButton size="lg" className="min-h-11">
        {replaces ? t.signInSwitch : t.signIn}
      </SubmitButton>
    </form>
  )
}
