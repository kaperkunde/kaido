"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { useState } from "react"

import { approveReviewAction } from "@/lib/actions/review"
import type { Decision, Delivery } from "@/lib/core/contracts/verdict"
import { UI } from "@/lib/strings/review"

import {
  choosable,
  DeliveryField,
  landsAs,
  type FixRepo,
} from "./delivery-field"
import { TARGET } from "./target"
import { useRun } from "./use-run"
import { VerdictPicker } from "./verdict-picker"

/** Approve the suggestion, or choose another. */
export function ReviewActions({
  number,
  recommended,
  fixRepos,
  byRules = true,
}: {
  number: number
  /** Whether a suggested delivery came from the rules. */
  byRules?: boolean
  recommended: Decision | null
  fixRepos: FixRepo[]
}) {
  const { pending, error, run } = useRun()
  const [picked, setPicked] = useState<Delivery | null>(null)
  const repo = fixRepos.find(
    (row) => recommended?.kind === "fix" && row.id === recommended.repoId,
  )
  const lands = picked ?? landsAs(repo, recommended)
  return (
    <div className="flex flex-col gap-2">
      {choosable(repo) && lands && (
        <div className="max-w-xs">
          <DeliveryField
            repo={repo}
            value={lands}
            onChange={setPicked}
            byRules={
              byRules &&
              recommended?.kind === "fix" &&
              recommended.delivery === lands
            }
          />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {recommended && (
          <Button
            className={TARGET}
            disabled={pending}
            onClick={() =>
              run(() =>
                approveReviewAction({ number, delivery: lands ?? undefined }),
              )
            }
          >
            {UI.approve}
          </Button>
        )}
        <VerdictPicker
          number={number}
          fixRepos={fixRepos}
          suggested={recommended}
          held={!byRules}
        />
      </div>
      <FormError error={error} />
    </div>
  )
}
