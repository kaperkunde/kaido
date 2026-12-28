"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { useState } from "react"

import { useRun } from "@/components/review/use-run"
import { suggestCheckLimitAction } from "@/lib/actions/fix"
import { SETUP } from "@/lib/strings/fix"

/** How long a check may take, and the button that looks how long they took. */
export function CheckLimit({
  repoId,
  value,
  onChange,
  error,
}: {
  repoId: string
  value: string
  onChange: (value: string) => void
  error?: string
}) {
  const { pending, error: refused, run } = useRun()
  const [said, setSaid] = useState<string | null>(null)
  const id = `checkMinutes-${repoId}`
  return (
    <div className="flex flex-col gap-2">
      <Field
        label={SETUP.checkMinutes}
        htmlFor={id}
        hint={SETUP.checkMinutesHint}
        error={error}
      >
        <Input
          id={id}
          name="checkMinutes"
          // Checked on the server: the browser cannot show what is wrong with
          // a field that is folded away.
          inputMode="numeric"
          className="min-h-11"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </Field>
      <Button
        type="button"
        variant="outline"
        className="min-h-11 self-start"
        disabled={pending}
        onClick={() =>
          run(
            () => suggestCheckLimitAction({ repoId }),
            ({ minutes, slowest }) => {
              onChange(String(minutes))
              setSaid(SETUP.suggested(slowest.name, slowest.minutes))
            },
          )
        }
      >
        {SETUP.suggest}
      </Button>
      {said && !refused && <p className="text-sm wrap-anywhere">{said}</p>}
      <FormError error={refused} />
    </div>
  )
}
