"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormStatus } from "@kaperkunde/ui/form-status"
import { useState } from "react"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { runPullFixerAction } from "@/lib/actions/pulls"
import { PULLS } from "@/lib/strings/pulls"

export function RunFixerButton() {
  const { pending, error, run } = useRun()
  const [message, setMessage] = useState<string | null>(null)

  const start = () => {
    setMessage(null)
    run<{ started: number; unreadable: string[] }>(
      () => runPullFixerAction({}),
      ({ started, unreadable }) =>
        setMessage(
          [
            PULLS.started(started),
            unreadable.length ? PULLS.notRead(unreadable) : null,
          ]
            .filter(Boolean)
            .join(" "),
        ),
    )
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        variant="outline"
        className={TARGET}
        disabled={pending}
        onClick={start}
      >
        {pending ? PULLS.running : PULLS.run}
      </Button>
      <FormStatus error={error} message={message} />
    </div>
  )
}
