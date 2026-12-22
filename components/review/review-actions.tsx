"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"

import { approveReviewAction } from "@/lib/actions/review"
import type { Decision } from "@/lib/core/contracts/verdict"
import { UI } from "@/lib/strings/review"

import { TARGET } from "./target"
import { useRun } from "./use-run"
import { VerdictPicker, type FixRepo } from "./verdict-picker"

/** Approve the suggestion, or choose another. */
export function ReviewActions({
  number,
  recommended,
  fixRepos,
}: {
  number: number
  recommended: Decision | null
  fixRepos: FixRepo[]
}) {
  const { pending, error, run } = useRun()
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap gap-2">
        {recommended && (
          <Button
            className={TARGET}
            disabled={pending}
            onClick={() => run(() => approveReviewAction({ number }))}
          >
            {UI.approve}
          </Button>
        )}
        <VerdictPicker
          number={number}
          fixRepos={fixRepos}
          suggested={recommended}
        />
      </div>
      <FormError error={error} />
    </div>
  )
}
