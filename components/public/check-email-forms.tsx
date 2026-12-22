"use client"

import { IDLE } from "@kaperkunde/next-kit"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { SubmitButton } from "@kaperkunde/ui/submit-button"
import { useActionState } from "react"

import { resendConfirmation, sendToOtherAddress } from "@/lib/actions/portal"
import { publicStrings as t } from "@/lib/strings/public"

export function CheckEmailForms({ org, app }: { org: string; app: string }) {
  const [sent, resend] = useActionState(resendConfirmation, IDLE)
  const [changed, change] = useActionState(sendToOtherAddress, IDLE)
  const hidden = (
    <>
      <input type="hidden" name="org" value={org} />
      <input type="hidden" name="app" value={app} />
    </>
  )
  return (
    <div className="flex flex-col gap-2">
      <form action={resend} className="flex flex-col gap-2">
        {hidden}
        <SubmitButton variant="outline" size="lg" className="min-h-11">
          {t.resend}
        </SubmitButton>
        <FormNote message={sent.status === "ok" ? t.resent : null} />
        <FormError error={sent.status === "error" ? sent.error : null} />
      </form>
      <details>
        <summary className="flex min-h-11 cursor-pointer items-center justify-center text-sm underline">
          {t.useAnother}
        </summary>
        <form action={change} className="flex flex-col gap-2 text-left">
          {hidden}
          <Field label={t.emailLabel} htmlFor="email">
            <Input
              id="email"
              name="email"
              type="email"
              required
              className="min-h-11"
              placeholder={t.emailPlaceholder}
            />
          </Field>
          <FormError
            error={changed.status === "error" ? changed.error : null}
          />
          <SubmitButton size="lg" className="min-h-11">
            {t.useAnotherSend}
          </SubmitButton>
        </form>
      </details>
    </div>
  )
}
