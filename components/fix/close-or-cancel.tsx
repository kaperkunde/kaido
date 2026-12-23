"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"

import { useRun } from "@/components/review/use-run"
import { stopFixRunAction } from "@/lib/actions/fix"
import { closeIssueAction } from "@/lib/actions/review"
import type { CloseAdvice } from "@/lib/core/contracts/verdict"
import { ABANDON } from "@/lib/strings/fix"

/**
 * The two ways out beside an answer, while the fixer waits for one: what it
 * recommends, and stopping it. One press each: a closed issue can be reopened.
 */
export function CloseOrCancel({
  number,
  runId,
  advice,
  onDone,
}: {
  number: number
  runId: string
  advice: CloseAdvice | null
  onDone?: (how: "closed" | "cancelled") => void
}) {
  const { pending, error, run } = useRun()
  const done = (how: "closed" | "cancelled") => () => onDone?.(how)
  return (
    <div className="bg-muted flex flex-col gap-2 rounded-lg p-3">
      {advice && (
        <div>
          <p className="font-semibold">{ABANDON.advises[advice.reason]}</p>
          {/* The session's own words: plain text only. */}
          <p className="break-words">{advice.why}</p>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {advice && (
          <Button
            size="lg"
            className="min-h-11"
            disabled={pending}
            onClick={() =>
              run(
                () => closeIssueAction({ number, reason: advice.reason }),
                done("closed"),
              )
            }
          >
            {ABANDON.closeIssue}
          </Button>
        )}
        <Button
          variant="outline"
          size="lg"
          className="min-h-11"
          disabled={pending}
          onClick={() =>
            run(() => stopFixRunAction({ runId }), done("cancelled"))
          }
        >
          {ABANDON.cancelFix}
        </Button>
      </div>
      <p className="text-muted-foreground text-xs">{ABANDON.cancelHint}</p>
      <FormError error={error} />
    </div>
  )
}
