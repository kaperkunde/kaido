"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Checkbox, Select, Textarea } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { useRouter } from "next/navigation"
import { useId, useState } from "react"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { refileFixerIssueAction } from "@/lib/actions/review"
import { paths } from "@/lib/core/urls"
import { FINDING, REFILE } from "@/lib/strings/findings"

/** A person writes what the other app gets, starting from the fixer's words. */
export function RefileIssue({
  number,
  apps,
  text: first,
}: {
  number: number
  apps: { slug: string; name: string }[]
  text: string
}) {
  const id = useId()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [app, setApp] = useState("")
  const [text, setText] = useState(first)
  const [checked, setChecked] = useState(false)
  const { pending, error, run } = useRun()

  if (!open) {
    return (
      <Button
        variant="outline"
        className={`${TARGET} self-start`}
        onClick={() => setOpen(true)}
      >
        {REFILE.open}
      </Button>
    )
  }
  return (
    <form
      aria-labelledby={`${id}-title`}
      className="border-border bg-card rounded-card flex flex-col gap-3 border p-4"
      onSubmit={(event) => {
        event.preventDefault()
        run(
          () => refileFixerIssueAction({ number, app, text, checked }),
          (filed) => router.push(paths.issue(filed.number)),
        )
      }}
    >
      <div>
        <h2 id={`${id}-title`}>{REFILE.title}</h2>
        <p className="text-muted-foreground text-sm">{REFILE.hint}</p>
      </div>
      <Field label={FINDING.app} htmlFor={`${id}-app`}>
        <Select
          id={`${id}-app`}
          className="min-h-11"
          required
          value={app}
          onChange={(event) => {
            setApp(event.target.value)
            setChecked(false)
          }}
        >
          <option value="" disabled>
            {FINDING.chooseApp}
          </option>
          {apps.map((row) => (
            <option key={row.slug} value={row.slug}>
              {row.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={REFILE.text} htmlFor={`${id}-text`}>
        <Textarea
          id={`${id}-text`}
          rows={8}
          required
          maxLength={4000}
          aria-describedby={`${id}-hint`}
          value={text}
          onChange={(event) => {
            setText(event.target.value)
            setChecked(false)
          }}
        />
      </Field>
      <p id={`${id}-hint`} className="text-muted-foreground text-sm">
        {REFILE.textHint}
      </p>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-1.5">
        <Checkbox
          required
          checked={checked}
          onChange={(event) => setChecked(event.target.checked)}
          className="mt-0.5 size-5"
        />
        <span>{REFILE.checked}</span>
      </label>
      <FormError error={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className={TARGET} disabled={pending}>
          {pending ? REFILE.sending : REFILE.send}
        </Button>
        <Button
          type="button"
          variant="plain"
          className={TARGET}
          disabled={pending}
          onClick={() => setOpen(false)}
        >
          {REFILE.cancel}
        </Button>
      </div>
    </form>
  )
}
