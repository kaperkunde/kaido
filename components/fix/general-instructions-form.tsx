"use client"

import { Button } from "@kaperkunde/ui/button"
import { Card, CardContent } from "@kaperkunde/ui/card"
import { FormStatus } from "@kaperkunde/ui/form-status"
import { Textarea } from "@kaperkunde/ui/input"
import { useId, useState } from "react"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { useDraft } from "@/components/rules/use-draft"
import { updateGeneralInstructionsAction } from "@/lib/actions/fix"
import { INSTRUCTIONS } from "@/lib/strings/fix"

/** What every session is told, and what belongs elsewhere. */
export function GeneralInstructionsForm({
  instructions,
  repositories,
  max,
}: {
  instructions: string
  repositories: string[]
  /** How long it may be. */
  max: number
}) {
  const id = useId()
  const [text, setText] = useDraft(instructions)
  const [saved, setSaved] = useState(false)
  const { pending, error, run } = useRun()
  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <h2>
          <label htmlFor={id}>{INSTRUCTIONS.general}</label>
        </h2>
        <p className="text-muted-foreground text-sm">
          {INSTRUCTIONS.generalHint}
        </p>
        <Textarea
          id={id}
          rows={8}
          className="h-auto"
          maxLength={max}
          value={text}
          onChange={(event) => {
            setText(event.target.value)
            setSaved(false)
          }}
        />
        <FormStatus error={error} message={saved ? INSTRUCTIONS.saved : null} />
        <Button
          className={`${TARGET} self-start`}
          disabled={pending}
          onClick={() =>
            run(
              () => updateGeneralInstructionsAction({ instructions: text }),
              () => setSaved(true),
            )
          }
        >
          {INSTRUCTIONS.save}
        </Button>
        <div className="text-muted-foreground flex flex-col gap-1 text-sm">
          <h3>{INSTRUCTIONS.placesTitle}</h3>
          <ul className="list-disc pl-5">
            {INSTRUCTIONS.places.map((place) => (
              <li key={place}>{place}</li>
            ))}
          </ul>
          <p className="wrap-anywhere">
            {INSTRUCTIONS.repositories(repositories)}
          </p>
        </div>
      </CardContent>
    </Card>
  )
}
