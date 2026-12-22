"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"

import { updateAppSettingsAction } from "@/lib/actions/apps"
import { common, setupStrings, webhookStrings } from "@/lib/strings/admin"

import { useAction } from "./use-action"
import { CreateSecretButton } from "./webhook-secret"

/** Wizard 03d: the URL, then its signing secret. */
export function WebhookUrlForm({
  app,
  url,
}: {
  app: string
  url: string | null
}) {
  const { run, pending, error, state } = useAction(updateAppSettingsAction)
  return (
    <div className="flex flex-col gap-2">
      <form
        className="flex flex-col gap-2 sm:flex-row"
        onSubmit={(event) => {
          event.preventDefault()
          const value = new FormData(event.currentTarget).get("webhookUrl")
          run({ app, webhookUrl: String(value ?? "") })
        }}
      >
        <Input
          name="webhookUrl"
          type="url"
          placeholder={common.urlExample}
          aria-label={webhookStrings.url}
          defaultValue={url ?? ""}
          className="h-11 flex-1"
        />
        <Button type="submit" size="lg" variant="outline" disabled={pending}>
          {common.save}
        </Button>
      </form>
      <FormError error={error?.error} />
      <FormNote message={state.status === "ok" ? common.saved : null} />
      {url && (
        <CreateSecretButton app={app} label={setupStrings.secretButton} />
      )}
    </div>
  )
}
