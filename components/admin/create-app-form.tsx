"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { useRouter } from "next/navigation"

import { createAppAction } from "@/lib/actions/apps"
import { paths } from "@/lib/core/urls"
import { appStrings, trustStrings } from "@/lib/strings/admin"

import { readTrust, TrustFields } from "./trust-fields"
import { useAction } from "./use-action"

/** Wizard 03b and "Add app". Goes on to the wizard or the app's page. */
export function CreateAppForm({
  next,
  orgUrl,
}: {
  next: "wizard" | "app"
  orgUrl: string
}) {
  const router = useRouter()
  const { run, pending, error } = useAction(createAppAction)
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        run(
          {
            name: String(form.get("name") ?? ""),
            slug: String(form.get("slug") ?? "") || undefined,
            acceptedTrust: readTrust(form),
          },
          ({ app }) =>
            router.push(
              next === "wizard"
                ? `${paths.welcome()}?step=3&app=${app.slug}`
                : paths.app(app.slug),
            ),
        )
      }}
    >
      <Field
        label={appStrings.name}
        htmlFor="name"
        error={error?.field === "name" ? error.error : undefined}
      >
        <Input id="name" name="name" required className="h-11" />
      </Field>
      <Field
        label={appStrings.slug}
        htmlFor="slug"
        hint={appStrings.slugHint(orgUrl)}
        error={error?.field === "slug" ? error.error : undefined}
      >
        <Input id="slug" name="slug" className="h-11" />
      </Field>
      <div>
        <h3 className="font-semibold">{trustStrings.title}?</h3>
        <p className="text-muted-foreground text-xs">
          {appStrings.changeLater}
        </p>
      </div>
      <TrustFields accepted={["verified_email", "unverified_email"]} />
      {error?.field !== "name" && error?.field !== "slug" && (
        <FormError error={error?.error} />
      )}
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? appStrings.creating : appStrings.create}
      </Button>
    </form>
  )
}
