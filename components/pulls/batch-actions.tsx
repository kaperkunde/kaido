"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { stopBatchAction, takeOutOfBatchAction } from "@/lib/actions/pulls"
import { BATCH } from "@/lib/strings/batches"

import type { PullRow } from "@/lib/core/pulls/list"

/** A merge that is tested in a batch, or waits for one, can be taken back. */
export function BatchActions({
  repoId,
  number,
  batch,
}: {
  repoId: string
  number: number
  batch: NonNullable<PullRow["batch"]>
}) {
  const { pending, error, run } = useRun()
  const { id, members } = batch
  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          className={TARGET}
          disabled={pending}
          onClick={() => run(() => takeOutOfBatchAction({ repoId, number }))}
        >
          {BATCH.takeOut}
        </Button>
        {id && members.length > 1 && (
          <Button
            variant="destructive-soft"
            className={TARGET}
            disabled={pending}
            onClick={() => {
              if (!window.confirm(BATCH.stopConfirm(members))) return
              run(() => stopBatchAction({ batchId: id }))
            }}
          >
            {BATCH.stop}
          </Button>
        )}
      </div>
      <FormError error={error} />
    </div>
  )
}
