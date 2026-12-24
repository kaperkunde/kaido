"use client"

import { Textarea } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { useId } from "react"

import { COMMENTS } from "@/lib/strings/fix"

/** What to build or change, sent along with a fix. */
export function FixNotes({
  value,
  onChange,
  question = false,
  offered = false,
}: {
  value: string
  onChange: (value: string) => void
  /** It answers what the fixer asked. */
  question?: boolean
  /** Beside answers to choose from. */
  offered?: boolean
}) {
  const id = useId()
  return (
    <Field
      label={
        offered
          ? COMMENTS.otherAnswer
          : question
            ? COMMENTS.answer
            : COMMENTS.notes
      }
      htmlFor={id}
      hint={COMMENTS.notesHint}
    >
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
