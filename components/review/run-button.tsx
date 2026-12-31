"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormStatus } from "@kaperkunde/ui/form-status"
import { useState } from "react"

import { reviewIssueAction, runReviewerAction } from "@/lib/actions/review"
import { UI } from "@/lib/strings/review"

import { TARGET } from "./target"
import { useRun } from "./use-run"

export function RunButton({
  number,
  label,
  variant = "default",
}: {
  /** Review only this issue. */
  number?: number
  label?: string
  variant?: "default" | "outline"
}) {
  const { pending, error, run } = useRun()
  const [message, setMessage] = useState<string | null>(null)

  function press() {
    setMessage(null)
    if (number === undefined) {
      run(
        () => runReviewerAction({}),
        ({ queued }) => setMessage(UI.reviewing(queued)),
      )
    } else {
      run(
        () => reviewIssueAction({ number }),
        ({ queued }) => setMessage(queued ? UI.oneInLine : null),
      )
    }
  }

  return (
    <div className="flex flex-col gap-1">
      <Button
        variant={variant}
        className={TARGET}
        onClick={press}
        disabled={pending}
      >
        {label ?? (number === undefined ? UI.runNow : UI.rerun)}
      </Button>
      <FormStatus error={error} message={message} />
    </div>
  )
}
