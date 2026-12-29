"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { useState } from "react"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { setIssueConfidentialAction } from "@/lib/actions/review"
import { confidentialCopy } from "@/lib/strings/trust"

/** Keeps an issue inside the team, or ends that. */
export function ConfidentialButton({
  number,
  confidential,
}: {
  number: number
  confidential: boolean
}) {
  const { pending, error, run } = useRun()
  const [refused, setRefused] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  function change() {
    if (confidential && !window.confirm(confidentialCopy.takeOffConfirm)) return
    setNote(null)
    run(
      () =>
        setIssueConfidentialAction({
          numbers: [number],
          confidential: !confidential,
        }),
      ({ issues: [issue] }) => {
        setRefused(issue?.error ?? null)
        const told = [
          issue?.told.length ? confidentialCopy.told(issue.told) : null,
          issue?.notYetTold.length
            ? confidentialCopy.notYetTold(issue.notYetTold)
            : null,
        ].filter(Boolean)
        setNote(told.join(" ") || null)
      },
    )
  }

  return (
    <div>
      <Button
        variant="plain"
        className={`${TARGET} text-primary px-0 font-medium`}
        disabled={pending}
        onClick={change}
      >
        {confidential ? confidentialCopy.takeOff : confidentialCopy.make}
      </Button>
      <FormNote message={note} />
      <FormError error={error ?? refused} />
    </div>
  )
}
