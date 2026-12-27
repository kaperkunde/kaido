"use client"

import { IDLE, type ActionState } from "@kaperkunde/next-kit"
import { FormError } from "@kaperkunde/ui/form-status"
import { Checkbox, Input, Select, Textarea } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { SubmitButton } from "@kaperkunde/ui/submit-button"
import { useRouter } from "next/navigation"
import { useActionState, useEffect, type ReactNode } from "react"

import {
  createRequestAction,
  fileReportAction,
  reportKaidoAndSwitch,
} from "@/lib/actions/trust"
import { MAX_TEXT_CHARS } from "@/lib/core/intake/schema"
import { paths } from "@/lib/core/urls"
import {
  confidentialCopy,
  kaidoCopy,
  receivedCopy,
  requestCopy as words,
} from "@/lib/strings/trust"

type Apps = { slug: string; name: string }[]

function AppField({ apps, typed }: { apps: Apps; typed?: string }) {
  return (
    <Field label={words.app} htmlFor="request-app">
      <Select
        id="request-app"
        name="app"
        className="min-h-11"
        defaultValue={typed}
      >
        {apps.map((app) => (
          <option key={app.slug} value={app.slug}>
            {app.name}
          </option>
        ))}
      </Select>
    </Field>
  )
}

export function NewRequestForm({ apps }: { apps: Apps }) {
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
      <AppField apps={apps} typed={typed?.app} />
    </RequestForm>
  )
}

/** Somebody else's words, with the address that gets the updates. */
export function ReceivedReportForm({ apps }: { apps: Apps }) {
  const [state, action] = useActionState(fileReportAction, IDLE)
  const typed = state.status === "error" ? state.values : undefined

  if (apps.length === 0) return <p>{words.noApps}</p>
  return (
    <RequestForm
      state={state}
      action={action}
      label={receivedCopy.text}
      hint={receivedCopy.textHint}
      maxLength={MAX_TEXT_CHARS}
      send={receivedCopy.send}
    >
      <AppField apps={apps} typed={typed?.app} />
      <Field label={receivedCopy.email} htmlFor="request-email">
        <Input
          id="request-email"
          name="email"
          type="email"
          required
          maxLength={254}
          autoComplete="off"
          className="min-h-11"
          aria-describedby="request-email-hint"
          defaultValue={typed?.email}
        />
      </Field>
      <p id="request-email-hint" className="text-muted-foreground text-sm">
        {receivedCopy.emailHint}
      </p>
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
  hint = words.textHint,
  maxLength = 8000,
  send,
  children,
}: {
  state: ActionState<{ number: number }>
  action: (form: FormData) => void
  label: string
  hint?: string
  maxLength?: number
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
          maxLength={maxLength}
          aria-describedby="request-hint"
          defaultValue={typed?.text}
        />
      </Field>
      <p id="request-hint" className="text-muted-foreground text-sm">
        {hint}
      </p>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-1.5">
        <Checkbox
          name="confidential"
          defaultChecked={typed?.confidential === "on"}
          aria-describedby="request-confidential-hint"
          className="mt-0.5 size-5"
        />
        <span className="flex flex-col">
          <span className="font-semibold">{confidentialCopy.label}</span>
          <span
            id="request-confidential-hint"
            className="text-muted-foreground text-sm"
          >
            {confidentialCopy.hint}
          </span>
        </span>
      </label>
      <FormError error={state.status === "error" ? state.error : null} />
      <SubmitButton size="lg" className="min-h-11" pendingText={words.sending}>
        {send}
      </SubmitButton>
    </form>
  )
}
