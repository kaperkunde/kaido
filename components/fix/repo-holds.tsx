"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { useState } from "react"

import { useRun } from "@/components/review/use-run"
import { describeRepositoryAction } from "@/lib/actions/reads"
import { READS } from "@/lib/strings/reads"

/** What a linked repository holds, as triage and the fixer are told. */
export function RepoHolds({
  repositoryId,
  holds,
  about,
}: {
  repositoryId: string
  holds: string
  /** What GitHub says, which counts while the field is empty. */
  about: string
}) {
  const [text, setText] = useState(holds)
  const [saved, setSaved] = useState(false)
  const { pending, error, run } = useRun()
  const id = `holds-${repositoryId}`
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        setSaved(false)
        run(
          () => describeRepositoryAction({ repositoryId, holds: text }),
          () => setSaved(true),
        )
      }}
    >
      <Field label={READS.holds} htmlFor={id} hint={READS.linkedHint}>
        <Input
          id={id}
          className="min-h-11"
          maxLength={300}
          placeholder={about || READS.holdsPlaceholder}
          value={text}
          onChange={(event) => {
            setText(event.target.value)
            setSaved(false)
          }}
        />
      </Field>
      <FormNote message={saved ? READS.saved : undefined} />
      <FormError error={error} />
      <Button
        type="submit"
        variant="outline"
        className="min-h-11 self-start"
        disabled={pending}
      >
        {pending ? READS.saving : READS.save}
      </Button>
    </form>
  )
}
