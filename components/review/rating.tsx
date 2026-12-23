"use client"

import { useId, useState } from "react"

import { Pill } from "@/components/shared/pill"
import { SeverityBadge } from "@/components/shared/severity-badge"
import { TRIAGE } from "@/lib/strings/review"

import { TriageForm } from "./triage-form"

/**
 * An issue's kind and severity, changed where they are shown: the chips are the
 * button. Sits in a wrapping row, where the form takes a line of its own.
 */
export function Rating(props: React.ComponentProps<typeof TriageForm>) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const { kind, severity } = props
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        className="focus-visible:outline-primary inline-flex min-h-11 min-w-11 cursor-pointer items-center gap-1 rounded-lg md:min-h-8"
        onClick={() => setOpen(!open)}
      >
        <span className="sr-only">{TRIAGE.edit}: </span>
        <Pill>{kind ? TRIAGE.kinds[kind] : TRIAGE.noKind}</Pill>
        <SeverityBadge severity={severity} />
        <span aria-hidden className="text-muted-foreground">
          {open ? "▴" : "▾"}
        </span>
      </button>
      {open && (
        <div id={id} className="text-foreground basis-full">
          <TriageForm
            // Fresh after a save or a review.
            key={[
              kind,
              severity,
              props.kindByHand,
              props.severityByHand,
            ].join()}
            {...props}
          />
        </div>
      )}
    </>
  )
}
