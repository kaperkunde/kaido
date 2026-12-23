"use client"

import { Textarea } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { useId } from "react"

import { COMMENTS } from "@/lib/strings/fix"

/** What to build or change, sent along with a fix. */
export function FixNotes({
  value,
  onChange,
}: {
  value: string
  onChange: (value: string) => void
}) {
  const id = useId()
  return (
    <Field label={COMMENTS.notes} htmlFor={id} hint={COMMENTS.notesHint}>
      <Textarea
        id={id}
        aria-describedby={`${id}-hint`}
        rows={3}
        maxLength={4000}
        className="h-auto"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  )
}
