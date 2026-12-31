"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Select } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { useRouter } from "next/navigation"
import { useId, useState } from "react"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { fileFixerFindingAction } from "@/lib/actions/fix"
import { FINDING } from "@/lib/strings/findings"

/** Files what stayed on the run. `apps`: a person says where it belongs. */
export function FileFinding({
  findingId,
  enableRepoId,
  apps,
}: {
  findingId: string
  enableRepoId?: string
  apps: { slug: string; name: string }[] | null
}) {
  const id = useId()
  const router = useRouter()
  const [app, setApp] = useState(apps?.[0]?.slug)
  const { pending, error, run } = useRun()
  return (
    <div className="flex flex-col gap-2">
      {apps && (
        <Field label={FINDING.app} htmlFor={id}>
          <Select
            id={id}
            className="min-h-11"
            value={app}
            onChange={(event) => setApp(event.target.value)}
          >
            {apps.map((row) => (
              <option key={row.slug} value={row.slug}>
                {row.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Button
        variant="outline"
        className={`${TARGET} self-start`}
        disabled={pending || (apps !== null && !app)}
        onClick={() =>
          run(
            () => fileFixerFindingAction({ findingId, app, enableRepoId }),
            () => router.refresh(),
          )
        }
      >
        {pending
          ? FINDING.filing
          : enableRepoId
            ? FINDING.enableFile
            : FINDING.file}
      </Button>
      <FormError error={error} />
    </div>
  )
}
