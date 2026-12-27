"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"

import { useRun } from "@/components/review/use-run"
import { tryBatchingAction } from "@/lib/actions/fix"
import { BATCH, BATCH_SETUP } from "@/lib/strings/batches"

import type { FixRepo } from "./fix-repo-form"

/** Whether the slow checks run on a batch's branch, and the button to see. */
export function BatchTrial({
  repoId,
  trial,
  ready,
  named,
}: {
  repoId: string
  trial: FixRepo["batchTrial"]
  ready: boolean
  /** The slow checks are saved. */
  named: boolean
}) {
  const { pending, error, run } = useRun()
  const running = trial?.state === "running"
  return (
    <div className="flex flex-col items-start gap-2 text-sm">
      <p className="wrap-anywhere">
        {running
          ? BATCH_SETUP.trialRuns
          : ready
            ? BATCH_SETUP.proven
            : !named
              ? BATCH.noNames
              : trial?.state === "failed" && trial.said
                ? trial.said
                : BATCH_SETUP.trialHint}
      </p>
      <Button
        type="button"
        variant="outline"
        className="min-h-11"
        disabled={pending || running || !named}
        onClick={() => run(() => tryBatchingAction({ repoId }))}
      >
        {BATCH_SETUP.trial}
      </Button>
      <FormError error={error} />
    </div>
  )
}
