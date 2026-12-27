"use client"

import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { SubmitButton } from "@kaperkunde/ui/submit-button"
import { IDLE } from "@kaperkunde/next-kit"
import { useActionState } from "react"

import { signIn } from "@/lib/actions/auth"

export function SignInForm({ resume }: { resume: string }) {
  const [state, action] = useActionState(signIn, IDLE)

  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="resume" value={resume} />
      <Field label="Email" htmlFor="email">
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          className="min-h-11"
          required
          defaultValue={
            state.status === "error" ? state.values?.email : undefined
          }
        />
      </Field>
      <Field
        label="Password"
        htmlFor="password"
        hint="For admins. Everybody else gets a link by email."
      >
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          className="min-h-11"
        />
      </Field>
      <FormError error={state.status === "error" ? state.error : null} />
      {state.status === "ok" && (
        <FormNote message="If that address has an account, a link is on its way." />
      )}
      <SubmitButton
        size="lg"
        className="min-h-11"
        name="intent"
        value="password"
      >
        Sign in
      </SubmitButton>
      <p className="text-muted-foreground text-center text-xs">or</p>
      <SubmitButton
        size="lg"
        className="min-h-11"
        variant="outline"
        name="intent"
        value="link"
      >
        Send me a sign-in link
      </SubmitButton>
    </form>
  )
}
