"use client"

import { FormError } from "@kaperkunde/ui/form-status"

import { CardList } from "@/components/shared/card-list"
import { RelativeTime } from "@/components/shared/relative-time"
import { revokeApiKeyAction, untrustApiKeyAction } from "@/lib/actions/apps"
import { trustApiKeyAction } from "@/lib/actions/trust"
import { common, keyStrings } from "@/lib/strings/admin"

import { ConfirmButton } from "./confirm-button"
import { NewApiKey } from "./new-key"
import { useAction } from "./use-action"

export type ApiKeyRow = {
  id: string
  label: string
  prefix: string
  createdAt: string
  lastUsedAt: string | null
  revokedAt: string | null
}

type IntakeKeyRow = ApiKeyRow & {
  trustedAt: string | null
  trustedBy: string | null
}

export function ApiKeys({ app, keys }: { app: string; keys: IntakeKeyRow[] }) {
  const { run, pending, error } = useAction(revokeApiKeyAction)
  const allow = useAction(trustApiKeyAction)
  const stop = useAction(untrustApiKeyAction)
  return (
    <section className="flex flex-col gap-3">
      <h2>{keyStrings.title}</h2>
      <NewApiKey app={app} />
      <CardList
        rows={keys}
        rowKey={(key) => key.id}
        empty={<p className="text-muted-foreground">{keyStrings.none}</p>}
        columns={[
          {
            header: keyStrings.columns.key,
            cell: (key) => (
              <>
                <code className="font-mono text-xs">{key.prefix}…</code>{" "}
                <span className="font-normal">{key.label}</span>
              </>
            ),
          },
          {
            header: keyStrings.columns.created,
            cell: (key) => <RelativeTime date={key.createdAt} />,
          },
          {
            header: keyStrings.columns.used,
            cell: (key) =>
              key.lastUsedAt ? (
                <RelativeTime date={key.lastUsedAt} />
              ) : (
                common.never
              ),
          },
          {
            header: keyStrings.columns.trust,
            cell: (key) =>
              key.revokedAt ? (
                "—"
              ) : (
                <span className="inline-flex flex-wrap items-center gap-2 [&_button]:min-h-11">
                  {key.trustedAt && keyStrings.mayVouch(key.trustedBy ?? "")}
                  <ConfirmButton
                    // Another button once it is allowed: it asks anew.
                    key={key.trustedAt ? "stop" : "allow"}
                    label={key.trustedAt ? keyStrings.stop : keyStrings.allow}
                    disabled={allow.pending || stop.pending}
                    onConfirm={() =>
                      (key.trustedAt ? stop : allow).run({ app, id: key.id })
                    }
                  />
                </span>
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
                  disabled={pending}
                  onConfirm={() => run({ app, id: key.id })}
                />
              ),
          },
        ]}
      />
      <FormError
        error={error?.error ?? allow.error?.error ?? stop.error?.error}
      />
      <p className="text-muted-foreground text-xs">{keyStrings.trustNote}</p>
      <p className="text-muted-foreground text-xs">{keyStrings.note}</p>
    </section>
  )
}
