"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { useState, useTransition } from "react"

import { pushIssueToForgeAction } from "@/lib/actions/forge"
import { forgeCopy } from "@/lib/strings/forge"

export function CreateIssueButton({
  number,
  host,
}: {
  number: number
  host: string
}) {
  const [error, setError] = useState<string>()
  const [pending, start] = useTransition()
  return (
    <span className="flex flex-col gap-1">
      <Button
        variant="outline"
        className="min-h-11"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const state = await pushIssueToForgeAction({ issue: number })
            setError(state.status === "error" ? state.error : undefined)
          })
        }
      >
        {forgeCopy.createIssue(host)}
      </Button>
      <FormError error={error} />
    </span>
  )
}
