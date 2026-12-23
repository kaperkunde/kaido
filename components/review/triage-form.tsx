"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Select } from "@kaperkunde/ui/input"
import { useState } from "react"

import { setIssueTriageAction } from "@/lib/actions/review"
import { IssueKind, Severity } from "@/lib/generated/prisma/enums"
import { TRIAGE } from "@/lib/strings/review"

import { TARGET } from "./target"
import { useRun } from "./use-run"

/** "" stands for what the review says. */
type Choice<T> = T | ""

export function TriageForm({
  number,
  kind,
  severity,
  kindByHand,
  severityByHand,
}: {
  number: number
  kind: IssueKind | null
  severity: Severity | null
  kindByHand: boolean
  severityByHand: boolean
}) {
  const [chosenKind, setKind] = useState<Choice<IssueKind>>(
    kindByHand && kind ? kind : "",
  )
  const [chosenSeverity, setSeverity] = useState<Choice<Severity>>(
    severityByHand && severity ? severity : "",
  )
  const { pending, error, run } = useRun()
  const bug = chosenKind === "" || chosenKind === "bug"

  const fromReview = (value: string | null, byHand: boolean) =>
    byHand || !value ? TRIAGE.fromReview : `${TRIAGE.fromReview}: ${value}`

  return (
    <form
      className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-end"
      onSubmit={(event) => {
        event.preventDefault()
        run<object>(() =>
          setIssueTriageAction({
            number,
            kind: chosenKind || null,
            severity: bug ? chosenSeverity || null : undefined,
          }),
        )
      }}
    >
      <label className="flex flex-col gap-1 text-xs font-semibold">
        {TRIAGE.kind}
        <Select
          aria-label={TRIAGE.kind}
          value={chosenKind}
          className="min-h-11 md:min-h-9 md:w-auto"
          onChange={(event) => setKind(event.target.value as Choice<IssueKind>)}
        >
          <option value="">
            {fromReview(kind && TRIAGE.kinds[kind], kindByHand)}
          </option>
          {Object.values(IssueKind).map((value) => (
            <option key={value} value={value}>
              {TRIAGE.kinds[value]}
            </option>
          ))}
        </Select>
      </label>
      <label className="flex flex-col gap-1 text-xs font-semibold">
        {TRIAGE.severity}
        <Select
          aria-label={TRIAGE.severity}
          value={bug ? chosenSeverity : ""}
          disabled={!bug}
          className="min-h-11 md:min-h-9 md:w-auto"
          onChange={(event) =>
            setSeverity(event.target.value as Choice<Severity>)
          }
        >
          <option value="">{fromReview(severity, severityByHand)}</option>
          {Object.values(Severity).map((value) => (
            <option key={value} value={value}>
              {TRIAGE.severities[value]}
            </option>
          ))}
        </Select>
      </label>
      <Button
        type="submit"
        variant="outline"
        className={TARGET}
        disabled={pending}
      >
        {TRIAGE.save}
      </Button>
      <FormError error={error} />
    </form>
  )
}
