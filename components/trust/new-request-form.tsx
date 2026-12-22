"use client"

import { IDLE } from "@kaperkunde/next-kit"
import { FormError } from "@kaperkunde/ui/form-status"
import { Select, Textarea } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { SubmitButton } from "@kaperkunde/ui/submit-button"
import { useRouter } from "next/navigation"
import { useActionState, useEffect } from "react"

import { createRequestAction } from "@/lib/actions/trust"
import { paths } from "@/lib/core/urls"
import { requestCopy as words } from "@/lib/strings/trust"

export function NewRequestForm({
  apps,
}: {
  apps: { slug: string; name: string }[]
}) {
  const [state, action] = useActionState(createRequestAction, IDLE)
  const typed = state.status === "error" ? state.values : undefined
  const router = useRouter()
  const filed = state.status === "ok" ? state.number : null
  useEffect(() => {
    if (filed !== null) router.push(paths.issue(filed))
  }, [filed, router])

  if (apps.length === 0) return <p>{words.noApps}</p>
  return (
    <form
      action={action}
      className="border-border bg-card rounded-card flex max-w-2xl flex-col gap-3 border p-4"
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
      <Field label={words.text} htmlFor="request-text">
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
        {words.send}
      </SubmitButton>
    </form>
  )
}
