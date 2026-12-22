"use client"

import { Button } from "@kaperkunde/ui/button"
import { CopyButton } from "@kaperkunde/ui/copy-button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"

import { createApiKeyAction } from "@/lib/actions/apps"
import { keyStrings } from "@/lib/strings/admin"

import { useAction } from "./use-action"

function download(key: string) {
  const url = URL.createObjectURL(
    new Blob([`KAIDO_API_KEY=${key}\n`], { type: "text/plain" }),
  )
  const link = document.createElement("a")
  link.href = url
  link.download = "kaido.env"
  link.click()
  URL.revokeObjectURL(url)
}

/** Creates a key and shows it once (wizard 03d, the API keys tab). */
export function NewApiKey({ app }: { app: string }) {
  const { run, pending, error, state } = useAction(createApiKeyAction)
  return (
    <div className="flex flex-col gap-3">
      {state.status === "ok" && (
        <div className="border-warning bg-warning-soft rounded-card flex flex-col gap-2 border p-4">
          <p className="font-semibold">
            {keyStrings.intake} · {keyStrings.once}
          </p>
          <code className="font-mono text-xs break-all">{state.key}</code>
          <div className="flex flex-wrap gap-2">
            <CopyButton value={state.key} label={keyStrings.copy} size="lg" />
            <Button
              type="button"
              size="lg"
              variant="outline"
              onClick={() => download(state.key)}
            >
              {keyStrings.download}
            </Button>
          </div>
          <p className="text-xs">{keyStrings.copyNow}</p>
        </div>
      )}
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          const label = new FormData(event.currentTarget).get("label")
          run({ app, label: String(label ?? "") || undefined })
        }}
      >
        <Field label={keyStrings.label} htmlFor="label" className="flex-1">
          <Input
            id="label"
            name="label"
            maxLength={60}
            placeholder={keyStrings.defaultLabel}
            className="h-11"
          />
        </Field>
        <Button type="submit" size="lg" disabled={pending}>
          {pending ? keyStrings.creating : keyStrings.create}
        </Button>
      </form>
      <FormError error={error?.error} />
    </div>
  )
}
