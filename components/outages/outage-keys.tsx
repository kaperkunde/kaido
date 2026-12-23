"use client"

import { Button } from "@kaperkunde/ui/button"
import { CopyableValue } from "@kaperkunde/ui/copy-button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"

import type { ApiKeyRow } from "@/components/admin/api-keys"
import { ConfirmButton } from "@/components/admin/confirm-button"
import { useAction } from "@/components/admin/use-action"
import { CardList } from "@/components/shared/card-list"
import { RelativeTime } from "@/components/shared/relative-time"
import {
  createOutageKeyAction,
  revokeOutageKeyAction,
} from "@/lib/actions/outages"
import { common } from "@/lib/strings/admin"
import { OUTAGES } from "@/lib/strings/outages"

export function OutageKeys({ keys }: { keys: ApiKeyRow[] }) {
  const create = useAction(createOutageKeyAction)
  const revoke = useAction(revokeOutageKeyAction)
  return (
    <section className="flex flex-col gap-3">
      <h2>{OUTAGES.keys}</h2>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          const label = new FormData(event.currentTarget).get("label")
          create.run({ label: String(label ?? "").trim() || undefined })
        }}
      >
        <Field label={OUTAGES.label} htmlFor="label" className="flex-1">
          <Input
            id="label"
            name="label"
            maxLength={60}
            placeholder={OUTAGES.source}
            className="h-11"
          />
        </Field>
        <Button type="submit" size="lg" disabled={create.pending}>
          {create.pending ? OUTAGES.creating : OUTAGES.create}
        </Button>
      </form>
      <FormError error={create.error?.error} />
      {create.state.status === "ok" && (
        <div className="flex flex-col gap-1">
          <p className="text-warning text-xs font-semibold">{OUTAGES.once}</p>
          <CopyableValue
            value={JSON.stringify({
              Authorization: `Bearer ${create.state.key}`,
            })}
            className="break-all"
          />
        </div>
      )}
      <CardList
        rows={keys}
        rowKey={(key) => key.id}
        empty={<p className="text-muted-foreground">{OUTAGES.noKeys}</p>}
        columns={[
          {
            header: OUTAGES.columns.key,
            cell: (key) => (
              <>
                {key.label}{" "}
                <code className="font-mono text-xs font-normal">
                  {key.prefix}…
                </code>
              </>
            ),
          },
          {
            header: OUTAGES.columns.created,
            cell: (key) => <RelativeTime date={key.createdAt} />,
          },
          {
            header: OUTAGES.columns.used,
            cell: (key) =>
              key.lastUsedAt ? (
                <RelativeTime date={key.lastUsedAt} />
              ) : (
                common.never
              ),
          },
          {
            header: "",
            cell: (key) =>
              key.revokedAt ? (
                <span className="text-muted-foreground">{common.revoked}</span>
              ) : (
                <ConfirmButton
                  label={common.revoke}
                  disabled={revoke.pending}
                  onConfirm={() => revoke.run({ id: key.id })}
                />
              ),
          },
        ]}
      />
      <FormError error={revoke.error?.error} />
    </section>
  )
}
