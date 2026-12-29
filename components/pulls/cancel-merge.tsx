"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { cancelPullMergeAction } from "@/lib/actions/pulls"

/** Takes back a merge that waits. The work on it goes on. */
export function CancelMerge({
  runId,
  label,
}: {
  runId: string
  label: string
}) {
  const { pending, error, run } = useRun()
  return (
    <div>
      <Button
        variant="outline"
        className={TARGET}
        disabled={pending}
        onClick={() => run(() => cancelPullMergeAction({ runId }))}
      >
        {label}
      </Button>
      <FormError error={error} />
    </div>
  )
}
