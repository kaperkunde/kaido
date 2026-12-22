"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { SwitchRow } from "@kaperkunde/ui/switch"
import { useState, useTransition } from "react"

import { setForgeSyncAction, syncForgeNowAction } from "@/lib/actions/forge"
import { forgeCopy } from "@/lib/strings/forge"

export function SyncSwitches({
  appId,
  pushIssues,
  pullBotIssues,
}: {
  appId: string
  pushIssues: boolean
  pullBotIssues: boolean
}) {
  const [error, setError] = useState<string>()
  const [note, setNote] = useState<string>()
  const [pending, start] = useTransition()

  const set = (change: { pushIssues?: boolean; pullBotIssues?: boolean }) =>
    start(async () => {
      const state = await setForgeSyncAction({ app: appId, ...change })
      setError(state.status === "error" ? state.error : undefined)
    })

  return (
    <div className="flex flex-col gap-2">
      <SwitchRow
        id="forge-push"
        label={forgeCopy.push}
        description={forgeCopy.pushHint}
        defaultChecked={pushIssues}
        onChange={(event) => set({ pushIssues: event.target.checked })}
      />
      <SwitchRow
        id="forge-bots"
        label={forgeCopy.bots}
        defaultChecked={pullBotIssues}
        onChange={(event) => set({ pullBotIssues: event.target.checked })}
      />
      <Button
        variant="outline"
        className="min-h-11 self-start"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const state = await syncForgeNowAction({ app: appId })
            setError(state.status === "error" ? state.error : undefined)
            setNote(
              state.status === "ok" ? forgeCopy.synced(state.read) : undefined,
            )
          })
        }
      >
        {forgeCopy.syncNow}
      </Button>
      <FormNote message={note} />
      <FormError error={error} />
    </div>
  )
}
