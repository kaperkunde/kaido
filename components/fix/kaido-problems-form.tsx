"use client"

import { Button } from "@kaperkunde/ui/button"
import { Card, CardContent } from "@kaperkunde/ui/card"
import { FormStatus } from "@kaperkunde/ui/form-status"
import { Select } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { useId, useState } from "react"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { setKaidoProblemAppAction } from "@/lib/actions/fix"
import { KAIDO_PROBLEMS } from "@/lib/strings/findings"

/** Which app gets what the fixer files about Kaido itself. */
export function KaidoProblemsForm({
  appId,
  apps,
}: {
  appId: string | null
  apps: { id: string; name: string; organization: string }[]
}) {
  const id = useId()
  const [chosen, setChosen] = useState(appId ?? "")
  const [saved, setSaved] = useState(false)
  const { pending, error, run } = useRun()
  const several = new Set(apps.map((app) => app.organization)).size > 1
  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <h2>{KAIDO_PROBLEMS.title}</h2>
        <p className="text-muted-foreground text-sm">{KAIDO_PROBLEMS.hint}</p>
        <Field label={KAIDO_PROBLEMS.label} htmlFor={id}>
          <Select
            id={id}
            className="min-h-11"
            value={chosen}
            onChange={(event) => {
              setChosen(event.target.value)
              setSaved(false)
            }}
          >
            <option value="">{KAIDO_PROBLEMS.none}</option>
            {apps.map((app) => (
              <option key={app.id} value={app.id}>
                {several ? `${app.organization}: ${app.name}` : app.name}
              </option>
            ))}
          </Select>
        </Field>
        <FormStatus
          error={error}
          message={saved ? KAIDO_PROBLEMS.saved : null}
        />
        <Button
          className={`${TARGET} self-start`}
          disabled={pending}
          onClick={() =>
            run(
              () => setKaidoProblemAppAction({ appId: chosen || null }),
              () => setSaved(true),
            )
          }
        >
          {KAIDO_PROBLEMS.save}
        </Button>
      </CardContent>
    </Card>
  )
}
