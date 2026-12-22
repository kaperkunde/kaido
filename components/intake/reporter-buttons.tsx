"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { useState, useTransition } from "react"

import {
  blockReporterAction,
  clearReporterFlagAction,
  reembedAllAction,
  unblockReporterAction,
} from "@/lib/actions/intake"
import { reporters as words } from "@/lib/strings/intake"

/** Runs one action at a time and shows why it failed. */
function useRun() {
  const [pending, start] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const run = (
    action: () => Promise<{ status: string; error?: string }>,
  ): void =>
    start(async () => {
      const state = await action()
      setError(state.status === "error" ? (state.error ?? null) : null)
    })
  return { pending, error, run }
}

export function ReporterButtons({
  id,
  blocked,
  flagged,
}: {
  id: string
  blocked: boolean
  flagged: boolean
}) {
  const { pending, error, run } = useRun()
  return (
    // Above the card's link overlay.
    <div className="relative z-10 flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant={blocked ? "outline" : "destructive-soft"}
        className="min-h-11 md:min-h-8"
        disabled={pending}
        onClick={() =>
          run(() =>
            (blocked ? unblockReporterAction : blockReporterAction)({ id }),
          )
        }
      >
        {blocked ? words.unblock : words.block}
      </Button>
      {flagged && (
        <Button
          type="button"
          variant="ghost"
          className="min-h-11 md:min-h-8"
          disabled={pending}
          onClick={() => run(() => clearReporterFlagAction({ id }))}
        >
          {words.clearFlag}
        </Button>
      )}
      <FormError error={error} />
    </div>
  )
}

/** Shown while stored texts have no vector of the current model. */
export function ReembedNotice({ count }: { count: number }) {
  const { pending, error, run } = useRun()
  return (
    <div className="border-border bg-card rounded-card flex flex-col items-start gap-2 border p-4">
      <p>{words.stale(count)}</p>
      <Button
        type="button"
        variant="outline"
        className="min-h-11 md:min-h-8"
        disabled={pending}
        onClick={() => run(() => reembedAllAction({}))}
      >
        {pending ? words.reembedding : words.reembed}
      </Button>
      <FormError error={error} />
    </div>
  )
}
