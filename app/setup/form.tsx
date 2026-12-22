"use client"

import { FormError } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { SubmitButton } from "@kaperkunde/ui/submit-button"
import { IDLE } from "@kaperkunde/next-kit"
import { useActionState } from "react"

import { setUp } from "@/lib/actions/auth"

const FIELDS = [
  ["token", "Setup token", "password", "off"],
  ["name", "Your name", "text", "name"],
  ["email", "Email", "email", "username"],
  ["password", "Password", "password", "new-password"],
  ["verify", "Password again", "password", "new-password"],
] as const

export function SetupForm() {
  const [state, action] = useActionState(setUp, IDLE)
  const failed = state.status === "error" ? state : undefined

  return (
    <form action={action} className="flex flex-col gap-3">
      {FIELDS.map(([name, label, type, autoComplete]) => (
        <Field
          key={name}
          label={label}
          htmlFor={name}
          error={failed?.field === name ? failed.error : undefined}
        >
          <Input
            id={name}
            name={name}
            type={type}
            autoComplete={autoComplete}
            required
            defaultValue={failed?.values?.[name]}
          />
        </Field>
      ))}
      {!failed?.field && <FormError error={failed?.error} />}
      <SubmitButton size="lg" pendingText="Creating…">
        Create admin
      </SubmitButton>
    </form>
  )
}
