"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { useRouter } from "next/navigation"
import { useState, useTransition } from "react"

import { stopFixRunAction } from "@/lib/actions/fix"
import { RUNS } from "@/lib/strings/fix"

/**
 * For a run that only reproduces, or whose issue is closed: any other has the
 * card of its issue.
 */
export function StopRun({ runId }: { runId: string }) {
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

  return (
    <>
      <Button
        variant="destructive-soft"
        size="lg"
        className="min-h-11"
        disabled={pending}
        onClick={stop}
      >
        {pending ? RUNS.stopping : RUNS.stop}
      </Button>
      <FormError error={error} />
    </>
  )
}
