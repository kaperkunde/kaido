"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { useRouter } from "next/navigation"
import { useState, useTransition } from "react"

import { retryFixRunAction, stopFixRunAction } from "@/lib/actions/fix"
import { paths } from "@/lib/core/urls"
import { RUNS } from "@/lib/strings/fix"

export function RunActions({
  runId,
  canStop,
  canRetry,
}: {
  runId: string
  canStop: boolean
  canRetry: boolean
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string>()

  const stop = () => {
    if (!window.confirm(RUNS.stopConfirm)) return
    startTransition(async () => {
      const result = await stopFixRunAction({ runId })
      setError(result.status === "error" ? result.error : undefined)
      router.refresh()
    })
  }
  const retry = () =>
    startTransition(async () => {
      const result = await retryFixRunAction({ runId })
      if (result.status === "ok") {
        router.push(paths.fixRun(result.runId))
      } else if (result.status === "error") {
        setError(result.error)
      }
    })

  return (
    <>
      {canStop && (
        <Button
          variant="destructive-soft"
          size="lg"
          className="min-h-11"
          disabled={pending}
          onClick={stop}
        >
          {pending ? RUNS.stopping : RUNS.stop}
        </Button>
      )}
      {canRetry && (
        <Button
          size="lg"
          className="min-h-11"
          disabled={pending}
          onClick={retry}
        >
          {pending ? RUNS.retrying : RUNS.retry}
        </Button>
      )}
      <FormError error={error} />
    </>
  )
}
