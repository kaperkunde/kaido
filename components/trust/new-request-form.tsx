"use client"

import { IDLE, type ActionState } from "@kaperkunde/next-kit"
import { FormError } from "@kaperkunde/ui/form-status"
import { Select, Textarea } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { SubmitButton } from "@kaperkunde/ui/submit-button"
import { useRouter } from "next/navigation"
import { useActionState, useEffect, type ReactNode } from "react"

import { createRequestAction, reportKaidoAndSwitch } from "@/lib/actions/trust"
import { paths } from "@/lib/core/urls"
import { kaidoCopy, requestCopy as words } from "@/lib/strings/trust"

export function NewRequestForm({
  apps,
}: {
  apps: { slug: string; name: string }[]
}) {
  const [state, action] = useActionState(createRequestAction, IDLE)
  const typed = state.status === "error" ? state.values : undefined

  if (apps.length === 0) return <p>{words.noApps}</p>
  return (
    <RequestForm
      state={state}
      action={action}
      label={words.text}
      send={words.send}
    >
      <Field label={words.app} htmlFor="request-app">
        <Select
          id="request-app"
          name="app"
          className="min-h-11"
          defaultValue={typed?.app}
        >
          {apps.map((app) => (
            <option key={app.slug} value={app.slug}>
              {app.name}
            </option>
          ))}
        </Select>
      </Field>
    </RequestForm>
  )
}

/** The same form for Kaido itself: there is no app to choose. */
export function KaidoProblemForm() {
  const [state, action] = useActionState(reportKaidoAndSwitch, IDLE)
  return (
    <RequestForm
      state={state}
      action={action}
      label={kaidoCopy.text}
      send={kaidoCopy.send}
    />
  )
}

/** The text and the button; opens the issue once it is filed. */
function RequestForm({
  state,
  action,
  label,
  send,
  children,
}: {
  state: ActionState<{ number: number }>
  action: (form: FormData) => void
  label: string
  send: string
  children?: ReactNode
}) {
  const typed = state.status === "error" ? state.values : undefined
  const router = useRouter()
  const filed = state.status === "ok" ? state.number : null
  useEffect(() => {
    if (filed !== null) router.push(paths.issue(filed))
  }, [filed, router])

  return (
    <form
      action={action}
      className="border-border bg-card rounded-card flex max-w-2xl flex-col gap-3 border p-4"
    >
      {children}
      <Field label={label} htmlFor="request-text">
        <Textarea
          id="request-text"
          name="text"
          rows={8}
          required
          maxLength={8000}
          aria-describedby="request-hint"
          defaultValue={typed?.text}
        />
      </Field>
      <p id="request-hint" className="text-muted-foreground text-sm">
        {words.textHint}
      </p>
      <FormError error={state.status === "error" ? state.error : null} />
      <SubmitButton size="lg" className="min-h-11" pendingText={words.sending}>
        {send}
      </SubmitButton>
    </form>
  )
}
