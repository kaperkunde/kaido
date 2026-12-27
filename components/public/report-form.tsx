"use client"

import { IDLE } from "@kaperkunde/next-kit"
import { FormError } from "@kaperkunde/ui/form-status"
import { Input, Textarea } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { SubmitButton } from "@kaperkunde/ui/submit-button"
import { useActionState, type ReactNode } from "react"

import { sendReply, sendReport } from "@/lib/actions/portal"
import { publicStrings as t } from "@/lib/strings/public"

/** The report form; with `reply` it answers a question about one issue. */
export function ReportForm({
  org,
  app,
  reply,
  askEmail,
  emailRequired,
  signedInAs,
  children,
}: {
  org: string
  app: string
  reply?: string
  askEmail?: boolean
  emailRequired?: boolean
  /** Sent as the address, which needs no confirming while that holds. */
  signedInAs?: string
  /** Between the fields and the button: the nudge cards. */
  children?: ReactNode
}) {
  const [state, action] = useActionState(reply ? sendReply : sendReport, IDLE)
  const failed = state.status === "error" ? state : null
  const errorFor = (name: string) =>
    failed?.field === name ? failed.error : undefined

  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="org" value={org} />
      <input type="hidden" name="app" value={app} />
      {reply && <input type="hidden" name="reply" value={reply} />}
      <Field
        label={reply ? t.replyLabel : t.textLabel}
        htmlFor="text"
        hint={reply ? undefined : t.textHint}
        error={errorFor("text")}
      >
        <Textarea
          id="text"
          name="text"
          rows={6}
          required
          minLength={10}
          maxLength={10000}
          defaultValue={failed?.values?.text}
        />
      </Field>
      {signedInAs && (
        <>
          <input type="hidden" name="email" value={signedInAs} />
          <p className="text-muted-foreground break-words">
            {t.sendingAs} <strong>{signedInAs}</strong>. {t.sendingAsWhy}
          </p>
        </>
      )}
      {askEmail && !signedInAs && (
        <Field label={t.emailLabel} htmlFor="email" error={errorFor("email")}>
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            placeholder={t.emailPlaceholder}
            required={emailRequired}
            className="min-h-11"
            defaultValue={failed?.values?.email}
          />
        </Field>
      )}
      {!reply && (
        // For bots: out of sight and out of the tab order.
        <div aria-hidden className="absolute -left-[9999px]">
          <label htmlFor="website">{t.honeypot}</label>
          <input id="website" name="website" tabIndex={-1} autoComplete="off" />
        </div>
      )}
      {children}
      <FormError error={failed && !failed.field ? failed.error : null} />
      <SubmitButton size="lg" className="min-h-11" pendingText={t.sending}>
        {reply ? t.replySend : t.send}
      </SubmitButton>
    </form>
  )
}
