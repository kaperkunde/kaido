"use client"

import { Button } from "@kaperkunde/ui/button"
import { Card, CardContent } from "@kaperkunde/ui/card"
import { Disclosure } from "@kaperkunde/ui/disclosure"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { useState } from "react"

import { updateAppSettingsAction } from "@/lib/actions/apps"
import type { TrustLevel } from "@/lib/generated/prisma/enums"
import {
  appStrings,
  common,
  dedupeStrings,
  trustStrings,
  webhookStrings,
} from "@/lib/strings/admin"

import { readTrust, TrustFields } from "./trust-fields"
import { useAction } from "./use-action"

/** The bar of 04b: the part of 0.5–1 each outcome takes. */
function ThresholdBar({ low, high }: { low: number; high: number }) {
  const at = (value: number) =>
    Math.min(100, Math.max(0, ((value - 0.5) / 0.5) * 100))
  return (
    <div>
      <div
        aria-hidden
        className="bg-muted flex h-3 overflow-hidden rounded-full"
      >
        <div style={{ width: `${at(low)}%` }} />
        <div
          className="bg-warning"
          style={{ width: `${Math.max(0, at(high) - at(low))}%` }}
        />
        <div className="bg-success flex-1" />
      </div>
      <div className="text-muted-foreground mt-1 flex justify-between gap-2 text-xs">
        <span>{dedupeStrings.below}</span>
        <span>
          {dedupeStrings.maybe} {low}
        </span>
        <span>
          {dedupeStrings.auto} {high}
        </span>
      </div>
    </div>
  )
}

/** Screen 04b: who may report, the webhook URL and duplicate detection. */
export function AppSettingsForm({
  app,
}: {
  app: {
    slug: string
    name: string
    acceptedTrust: TrustLevel[]
    webhookUrl: string | null
    dedupeLow: number
    dedupeHigh: number
  }
}) {
  const [low, setLow] = useState(app.dedupeLow)
  const [high, setHigh] = useState(app.dedupeHigh)
  const { run, pending, error, state } = useAction(updateAppSettingsAction)
  const fieldError = (name: string) =>
    error?.field === name ? error.error : undefined

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        const form = new FormData(event.currentTarget)
        run({
          app: app.slug,
          name: String(form.get("name") ?? ""),
          acceptedTrust: readTrust(form),
          webhookUrl: String(form.get("webhookUrl") ?? ""),
          dedupeLow: low,
          dedupeHigh: high,
        })
      }}
    >
      <Card>
        <CardContent className="flex flex-col gap-3">
          <Field
            label={appStrings.name}
            htmlFor="name"
            error={fieldError("name")}
          >
            <Input
              id="name"
              name="name"
              required
              defaultValue={app.name}
              className="h-11"
            />
          </Field>
          <h2>{trustStrings.title}</h2>
          <TrustFields accepted={app.acceptedTrust} />
          <p className="text-muted-foreground text-xs">{trustStrings.hint}</p>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="flex flex-col gap-3">
          <h2>{webhookStrings.title}</h2>
          <Field
            label={webhookStrings.url}
            htmlFor="webhookUrl"
            hint={webhookStrings.urlHint}
            error={fieldError("webhookUrl")}
          >
            <Input
              id="webhookUrl"
              name="webhookUrl"
              type="url"
              placeholder={common.urlExample}
              defaultValue={app.webhookUrl ?? ""}
              className="h-11"
            />
          </Field>
        </CardContent>
      </Card>
      <Disclosure
        title={dedupeStrings.title}
        description={`${dedupeStrings.auto} ${high} · ${dedupeStrings.maybe} ${low}`}
        defaultOpen={Boolean(
          fieldError("dedupeHigh") ?? fieldError("dedupeLow"),
        )}
      >
        <p className="text-muted-foreground">{dedupeStrings.lead}</p>
        <ThresholdBar low={low} high={high} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label={dedupeStrings.high}
            htmlFor="dedupeHigh"
            hint={dedupeStrings.highHint}
            error={fieldError("dedupeHigh")}
          >
            <Input
              id="dedupeHigh"
              type="number"
              min={0.5}
              max={1}
              step={0.01}
              value={high}
              onChange={(event) => setHigh(Number(event.target.value))}
              className="h-11"
            />
          </Field>
          <Field
            label={dedupeStrings.low}
            htmlFor="dedupeLow"
            hint={dedupeStrings.lowHint}
            error={fieldError("dedupeLow")}
          >
            <Input
              id="dedupeLow"
              type="number"
              min={0.5}
              max={1}
              step={0.01}
              value={low}
              onChange={(event) => setLow(Number(event.target.value))}
              className="h-11"
            />
          </Field>
        </div>
      </Disclosure>
      {!error?.field && <FormError error={error?.error} />}
      <FormNote message={state.status === "ok" ? common.saved : null} />
      <Button type="submit" size="lg" disabled={pending} className="self-start">
        {pending ? common.saving : common.saveChanges}
      </Button>
    </form>
  )
}
