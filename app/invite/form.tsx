"use client"

import { IDLE } from "@kaperkunde/next-kit"
import { FormError } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { SubmitButton } from "@kaperkunde/ui/submit-button"
import { useActionState } from "react"

import { acceptInvitation } from "@/lib/actions/orgs"
import { adminStrings } from "@/lib/strings/admin"

const FIELDS = [
  ["name", adminStrings.yourName, "text", "name"],
  ["password", adminStrings.password, "password", "new-password"],
  ["verify", adminStrings.verify, "password", "new-password"],
] as const

export function InviteForm({ token, email }: { token: string; email: string }) {
  const [state, action] = useActionState(acceptInvitation, IDLE)
  const failed = state.status === "error" ? state : undefined
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="token" value={token} />
      {/* For password managers; the server takes the invitation's address. */}
      <Field label="Email" htmlFor="email">
        <Input
          id="email"
          type="email"
          autoComplete="username"
          value={email}
          readOnly
          className="h-11"
        />
      </Field>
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
            className="h-11"
          />
        </Field>
      ))}
      {!failed?.field && <FormError error={failed?.error} />}
      <SubmitButton size="lg">{adminStrings.accept}</SubmitButton>
    </form>
  )
}
