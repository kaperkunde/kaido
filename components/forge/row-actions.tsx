"use client"

import type { ActionState } from "@kaperkunde/next-kit"
import { Button } from "@kaperkunde/ui/button"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { useState, useTransition } from "react"

import {
  checkRepositoryAccessAction,
  disconnectForgeAction,
  linkRepositoryAction,
  removeRepositoryAction,
  unlinkRepositoryAction,
} from "@/lib/actions/forge"
import { forgeCopy } from "@/lib/strings/forge"

function useCall() {
  const [error, setError] = useState<string>()
  const [pending, start] = useTransition()
  const call = <T extends object>(
    run: () => Promise<ActionState<T>>,
    done?: (result: T) => void,
  ) =>
    start(async () => {
      const state = await run()
      setError(state.status === "error" ? state.error : undefined)
      if (state.status === "ok") done?.(state)
    })
  return { error, pending, call }
}

export function RepositoryActions({
  repositoryId,
  name,
}: {
  repositoryId: string
  name: string
}) {
  const [note, setNote] = useState<string>()
  const { error, pending, call } = useCall()
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          className="min-h-11"
          disabled={pending}
          onClick={() => {
            setNote(undefined)
            call(
              () => checkRepositoryAccessAction({ repositoryId }),
              (result) =>
                setNote(
                  result.missing.length
                    ? forgeCopy.accessMissing(result.missing)
                    : forgeCopy.accessOk,
                ),
            )
          }}
        >
          {forgeCopy.checkAccess}
        </Button>
        <Button
          variant="destructive"
          className="min-h-11"
          disabled={pending}
          onClick={() => {
            if (!window.confirm(forgeCopy.removeConfirm(name))) return
            call(() => removeRepositoryAction({ repositoryId }))
          }}
        >
          {forgeCopy.remove}
        </Button>
      </div>
      <FormNote message={note} />
      <FormError error={error} />
    </div>
  )
}

/** Stops one app using a repository. */
export function UnlinkButton({
  app,
  repositoryId,
  label,
  confirm,
}: {
  app: string
  repositoryId: string
  label: string
  confirm: string
}) {
  const { error, pending, call } = useCall()
  return (
    <span className="flex flex-col items-start gap-1">
      <Button
        variant="outline"
        className="min-h-11"
        disabled={pending}
        onClick={() => {
          if (!window.confirm(confirm)) return
          call(() => unlinkRepositoryAction({ app, repositoryId }))
        }}
      >
        {label}
      </Button>
      <FormError error={error} />
    </span>
  )
}

/** Has an app use a repository the organization already added. */
export function UseButton({
  app,
  repositoryId,
}: {
  app: string
  repositoryId: string
}) {
  const { error, pending, call } = useCall()
  return (
    <span className="flex flex-col items-end gap-1">
      <Button
        variant="outline"
        className="min-h-11"
        disabled={pending}
        onClick={() => call(() => linkRepositoryAction({ app, repositoryId }))}
      >
        {forgeCopy.use}
      </Button>
      <FormError error={error} />
    </span>
  )
}

export function AddAppForm({
  repositoryId,
  apps,
}: {
  repositoryId: string
  apps: { slug: string; name: string }[]
}) {
  const { error, pending, call } = useCall()
  const [chosen, setChosen] = useState("")
  const app = apps.find((row) => row.slug === chosen)?.slug ?? apps[0]?.slug
  if (!app) return null
  return (
    <div className="flex flex-col gap-1">
      <div className="flex gap-2">
        <select
          aria-label={forgeCopy.addApp}
          className="border-input bg-field min-h-11 min-w-0 flex-1 rounded-lg border px-3"
          value={app}
          onChange={(event) => setChosen(event.target.value)}
        >
          {apps.map((row) => (
            <option key={row.slug} value={row.slug}>
              {row.name}
            </option>
          ))}
        </select>
        <Button
          variant="outline"
          className="min-h-11"
          disabled={pending}
          onClick={() =>
            call(() => linkRepositoryAction({ app, repositoryId }))
          }
        >
          {forgeCopy.add}
        </Button>
      </div>
      <FormError error={error} />
    </div>
  )
}

export function DisconnectButton({ connectionId }: { connectionId: string }) {
  const { error, pending, call } = useCall()
  return (
    <span className="flex flex-col items-end gap-1">
      <Button
        variant="destructive"
        className="min-h-11"
        disabled={pending}
        onClick={() => {
          if (!window.confirm(forgeCopy.disconnectConfirm)) return
          call(() => disconnectForgeAction({ connectionId }))
        }}
      >
        {forgeCopy.disconnect}
      </Button>
      <FormError error={error} />
    </span>
  )
}
