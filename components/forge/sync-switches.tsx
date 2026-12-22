"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { SwitchRow } from "@kaperkunde/ui/switch"
import { useState, useTransition } from "react"

import { updateAppSettingsAction } from "@/lib/actions/apps"
import { setForgeSyncAction, syncForgeNowAction } from "@/lib/actions/forge"
import { forgeCopy } from "@/lib/strings/forge"

/** What one repository pulls in. It holds for every app that uses it. */
export function RepositorySwitches({
  repositoryId,
  pullIssues,
  pullBotIssues,
}: {
  repositoryId: string
  pullIssues: boolean
  pullBotIssues: boolean
}) {
  const [error, setError] = useState<string>()
  const [note, setNote] = useState<string>()
  const [pull, setPull] = useState(pullIssues)
  const [pending, start] = useTransition()

  const set = (change: { pullIssues?: boolean; pullBotIssues?: boolean }) =>
    start(async () => {
      const state = await setForgeSyncAction({ repositoryId, ...change })
      setError(state.status === "error" ? state.error : undefined)
    })

  return (
    <div className="flex flex-col gap-2">
      <SwitchRow
        id={`pull-${repositoryId}`}
        label={forgeCopy.pull}
        description={forgeCopy.pullHint}
        checked={pull}
        onChange={(event) => {
          setPull(event.target.checked)
          set({ pullIssues: event.target.checked })
        }}
      />
      {pull && (
        <SwitchRow
          id={`bots-${repositoryId}`}
          label={forgeCopy.bots}
          defaultChecked={pullBotIssues}
          onChange={(event) => set({ pullBotIssues: event.target.checked })}
        />
      )}
      <Button
        variant="outline"
        className="min-h-11 self-start"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const state = await syncForgeNowAction({ repositoryId })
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

/** The app's own: its new issues also go to its repository. */
export function PushSwitch({
  app,
  pushIssues,
}: {
  app: string
  pushIssues: boolean
}) {
  const [error, setError] = useState<string>()
  const [, start] = useTransition()
  return (
    <div className="flex flex-col gap-2">
      <SwitchRow
        id="forge-push"
        label={forgeCopy.push}
        description={forgeCopy.pushHint}
        defaultChecked={pushIssues}
        onChange={(event) => {
          const pushIssuesToForge = event.target.checked
          start(async () => {
            const state = await updateAppSettingsAction({
              app,
              pushIssuesToForge,
            })
            setError(state.status === "error" ? state.error : undefined)
          })
        }}
      />
      <FormError error={error} />
    </div>
  )
}
