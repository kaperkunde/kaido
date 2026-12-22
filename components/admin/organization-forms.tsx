"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { Input, Textarea } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { useRouter } from "next/navigation"

import {
  createAndChooseOrganization,
  updateOrganizationAction,
} from "@/lib/actions/orgs"
import { paths } from "@/lib/core/urls"
import { common, orgStrings } from "@/lib/strings/admin"

import { useAction } from "./use-action"

const text = (form: FormData, name: string) => String(form.get(name) ?? "")

/** Wizard 03a. Goes on to the app step. */
export function CreateOrganizationForm({ site }: { site: string }) {
  const router = useRouter()
  const { run, pending, error } = useAction(createAndChooseOrganization)
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        run(
          {
            name: text(form, "name"),
            slug: text(form, "slug") || undefined,
            rules: text(form, "rules"),
          },
          () => router.push(`${paths.welcome()}?step=2`),
        )
      }}
    >
      <Field
        label={orgStrings.name}
        htmlFor="name"
        error={error?.field === "name" ? error.error : undefined}
      >
        <Input id="name" name="name" required className="h-11" />
      </Field>
      <Field
        label={orgStrings.slug}
        htmlFor="slug"
        hint={orgStrings.slugHint(site)}
        error={error?.field === "slug" ? error.error : undefined}
      >
        <Input id="slug" name="slug" className="h-11" />
      </Field>
      <Field
        label={orgStrings.rules}
        htmlFor="rules"
        hint={orgStrings.rulesHint}
      >
        <Textarea id="rules" name="rules" rows={4} className="h-auto" />
      </Field>
      {!error?.field && <FormError error={error?.error} />}
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? orgStrings.creating : orgStrings.create}
      </Button>
    </form>
  )
}

export function OrganizationSettingsForm({
  name,
  slug,
  site,
}: {
  name: string
  slug: string
  site: string
}) {
  const { run, pending, error, state } = useAction(updateOrganizationAction)
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        run({ name: text(form, "name"), slug: text(form, "slug") })
      }}
    >
      <Field
        label={orgStrings.name}
        htmlFor="name"
        error={error?.field === "name" ? error.error : undefined}
      >
        <Input
          id="name"
          name="name"
          required
          defaultValue={name}
          className="h-11"
        />
      </Field>
      <Field
        label={orgStrings.slug}
        htmlFor="slug"
        hint={orgStrings.slugChangeHint(site)}
        error={error?.field === "slug" ? error.error : undefined}
      >
        <Input
          id="slug"
          name="slug"
          required
          defaultValue={slug}
          className="h-11"
        />
      </Field>
      {!error?.field && <FormError error={error?.error} />}
      <FormNote message={state.status === "ok" ? common.saved : null} />
      <Button type="submit" size="lg" disabled={pending} className="self-start">
        {pending ? common.saving : common.saveChanges}
      </Button>
    </form>
  )
}
