"use client"

import { IDLE } from "@kaperkunde/next-kit"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { SubmitButton } from "@kaperkunde/ui/submit-button"
import { useActionState } from "react"

import { changePasswordAction } from "@/lib/actions/auth"
import { common, passwordStrings as t } from "@/lib/strings/admin"

const FIELDS = [
  ["current", t.current, "current-password"],
  ["password", t.password, "new-password"],
  ["verify", t.verify, "new-password"],
] as const

export function PasswordForm({
  email,
  hasPassword,
}: {
  email: string
  hasPassword: boolean
}) {
  const [state, action] = useActionState(changePasswordAction, IDLE)
  const failed = state.status === "error" ? state : undefined
  return (
    <section className="flex flex-col gap-3">
      <h2>{t.title}</h2>
      <p className="text-muted-foreground text-sm">
        {!hasPassword && `${t.none} `}
        {t.lead}
      </p>
      <form action={action} className="flex max-w-sm flex-col gap-3">
        {/* For password managers. */}
        <input
          type="text"
          autoComplete="username"
          aria-label={common.email}
          value={email}
          readOnly
          hidden
        />
        {FIELDS.filter(([name]) => hasPassword || name !== "current").map(
          ([name, label, autoComplete]) => (
            <Field
              key={name}
              label={label}
              htmlFor={`password-${name}`}
              error={failed?.field === name ? failed.error : undefined}
            >
              <Input
                id={`password-${name}`}
                name={name}
                type="password"
                autoComplete={autoComplete}
                required
                className="h-11"
              />
            </Field>
          ),
        )}
        {!failed?.field && <FormError error={failed?.error} />}
        <FormNote message={state.status === "ok" ? t.saved : null} />
        <SubmitButton size="lg" className="min-h-11">
          {hasPassword ? t.change : t.set}
        </SubmitButton>
      </form>
    </section>
  )
}
