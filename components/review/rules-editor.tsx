"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormStatus } from "@kaperkunde/ui/form-status"
import { Textarea } from "@kaperkunde/ui/input"
import { Switch } from "@kaperkunde/ui/switch"
import { useId, useState } from "react"

import { useDraft } from "@/components/rules/use-draft"
import {
  setAlwaysReviewFixesAction,
  updateAppRulesAction,
  updateOrgRulesAction,
} from "@/lib/actions/review"
import { UI } from "@/lib/strings/review"

import { TARGET } from "./target"
import { useRun } from "./use-run"

/** The organization's rules, or with `app` one app's and its toggle. */
export function RulesEditor({
  title,
  hint,
  rules,
  app,
}: {
  title: string
  hint: string
  rules: string
  app?: { slug: string; alwaysReviewFixes: boolean }
}) {
  const id = useId()
  const [text, setText] = useDraft(rules)
  const [saved, setSaved] = useState(false)
  const { pending, error, run } = useRun()

  function save() {
    run<{ done: boolean }>(
      () =>
        app
          ? updateAppRulesAction({ app: app.slug, rules: text })
          : updateOrgRulesAction({ rules: text }),
      () => setSaved(true),
    )
  }

  return (
    <section className="border-border bg-card rounded-card flex flex-col gap-2 border p-4">
      <div>
        <h2>
          <label htmlFor={id}>{title}</label>
        </h2>
        <p className="text-muted-foreground text-xs">{hint}</p>
      </div>
      <Textarea
        id={id}
        rows={10}
        className="h-auto"
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          setSaved(false)
        }}
      />
      {app && (
        <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3">
          <span>
            <span className="font-semibold">{UI.always}</span>
            <span className="text-muted-foreground block text-xs">
              {UI.alwaysHint}
            </span>
          </span>
          <Switch
            checked={app.alwaysReviewFixes}
            disabled={pending}
            onChange={(event) => {
              const enabled = event.target.checked
              run(() => setAlwaysReviewFixesAction({ app: app.slug, enabled }))
            }}
          />
        </label>
      )}
      <FormStatus error={error} message={saved ? UI.saved : null} />
      <Button
        className={`${TARGET} self-start`}
        disabled={pending}
        onClick={save}
      >
        {UI.save}
      </Button>
    </section>
  )
}
