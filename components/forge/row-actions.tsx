"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { useState, useTransition } from "react"

import {
  checkRepositoryAccessAction,
  disconnectForgeAction,
  unlinkRepositoryAction,
} from "@/lib/actions/forge"
import { forgeCopy } from "@/lib/strings/forge"

export function RepositoryActions({
  repositoryId,
  name,
}: {
  repositoryId: string
  name: string
}) {
  const [error, setError] = useState<string>()
  const [note, setNote] = useState<string>()
  const [pending, start] = useTransition()
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          className="min-h-11"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const state = await checkRepositoryAccessAction({ repositoryId })
              setError(state.status === "error" ? state.error : undefined)
              setNote(
                state.status !== "ok"
                  ? undefined
                  : state.missing.length
                    ? forgeCopy.accessMissing(state.missing)
                    : forgeCopy.accessOk,
              )
            })
          }
        >
          {forgeCopy.checkAccess}
        </Button>
        <Button
          variant="destructive"
          className="min-h-11"
          disabled={pending}
          onClick={() => {
            if (!window.confirm(forgeCopy.unlinkConfirm(name))) return
            start(async () => {
              const state = await unlinkRepositoryAction({ repositoryId })
              setError(state.status === "error" ? state.error : undefined)
            })
          }}
        >
          {forgeCopy.unlink}
        </Button>
      </div>
      <FormNote message={note} />
      <FormError error={error} />
    </div>
  )
}

export function DisconnectButton({ connectionId }: { connectionId: string }) {
  const [error, setError] = useState<string>()
  const [pending, start] = useTransition()
  return (
    <span className="flex flex-col items-end gap-1">
      <Button
        variant="destructive"
        className="min-h-11"
        disabled={pending}
        onClick={() => {
          if (!window.confirm(forgeCopy.disconnectConfirm)) return
          start(async () => {
            const state = await disconnectForgeAction({ connectionId })
            setError(state.status === "error" ? state.error : undefined)
          })
        }}
      >
        {forgeCopy.disconnect}
      </Button>
      <FormError error={error} />
    </span>
  )
}
