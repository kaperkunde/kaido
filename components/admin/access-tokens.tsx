"use client"

import { Button } from "@kaperkunde/ui/button"
import { CopyableValue } from "@kaperkunde/ui/copy-button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Input, Select } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"

import { CardList } from "@/components/shared/card-list"
import { RelativeTime } from "@/components/shared/relative-time"
import {
  createAdminTokenAction,
  revokeAdminTokenAction,
} from "@/lib/actions/orgs"
import { common, tokenStrings } from "@/lib/strings/admin"

import { ConfirmButton } from "./confirm-button"
import { useAction } from "./use-action"

export type TokenRow = {
  id: string
  name: string
  prefix: string
  admin: string
  lastUsedAt: string | null
  expiresAt: string | null
  revokedAt: string | null
}

export function AccessTokens({ tokens }: { tokens: TokenRow[] }) {
  const create = useAction(createAdminTokenAction)
  const revoke = useAction(revokeAdminTokenAction)
  const day = (date: string) => date.slice(0, 10)
  return (
    <section className="flex flex-col gap-3">
      <h2>{tokenStrings.title}</h2>
      <p className="text-muted-foreground">{tokenStrings.lead}</p>
      <form
        className="flex flex-col gap-2 sm:flex-row sm:items-end"
        onSubmit={(event) => {
          event.preventDefault()
          const form = new FormData(event.currentTarget)
          create.run({
            name: String(form.get("name") ?? ""),
            expiresInDays: Number(form.get("expiresInDays")),
          })
        }}
      >
        <Field label={tokenStrings.name} htmlFor="name" className="flex-1">
          <Input id="name" name="name" required className="h-11" />
        </Field>
        <Field label={tokenStrings.expires} htmlFor="expiresInDays">
          <Select
            id="expiresInDays"
            name="expiresInDays"
            defaultValue={90}
            className="h-11"
          >
            {tokenStrings.expiry.map(([days, label]) => (
              <option key={days} value={days}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <Button type="submit" size="lg" disabled={create.pending}>
          {tokenStrings.create}
        </Button>
      </form>
      <FormError error={create.error?.error} />
      {create.state.status === "ok" && (
        <div className="flex flex-col gap-1">
          <p className="text-warning text-xs font-semibold">
            {tokenStrings.shown}
          </p>
          <CopyableValue value={create.state.token} className="break-all" />
        </div>
      )}
      <CardList
        rows={tokens}
        rowKey={(token) => token.id}
        columns={[
          {
            header: tokenStrings.columns.token,
            cell: (token) => (
              <>
                {token.name}{" "}
                <code className="font-mono text-xs font-normal">
                  {token.prefix}…
                </code>
              </>
            ),
          },
          { header: tokenStrings.columns.by, cell: (token) => token.admin },
          {
            header: tokenStrings.columns.used,
            cell: (token) =>
              token.lastUsedAt ? (
                <RelativeTime date={token.lastUsedAt} />
              ) : (
                common.never
              ),
          },
          {
            header: tokenStrings.columns.until,
            cell: (token) =>
              token.expiresAt ? day(token.expiresAt) : common.never,
          },
          {
            header: "",
            cell: (token) =>
              token.revokedAt ? (
                <span className="text-muted-foreground">{common.revoked}</span>
              ) : (
                <ConfirmButton
                  label={common.revoke}
                  disabled={revoke.pending}
                  onConfirm={() => revoke.run({ id: token.id })}
                />
              ),
          },
        ]}
      />
      <FormError error={revoke.error?.error} />
    </section>
  )
}
