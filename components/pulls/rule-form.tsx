"use client"

import { Button } from "@kaperkunde/ui/button"
import { Card, CardContent } from "@kaperkunde/ui/card"
import { Disclosure } from "@kaperkunde/ui/disclosure"
import { FormStatus } from "@kaperkunde/ui/form-status"
import { Textarea } from "@kaperkunde/ui/input"
import { Switch } from "@kaperkunde/ui/switch"
import { useId, useState } from "react"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { updatePullRuleAction } from "@/lib/actions/pulls"
import { PULL_RULE } from "@/lib/strings/pulls"

export function PullRuleForm({
  enabled,
  rule,
  isDefault,
  defaultRule,
  repositories,
}: {
  enabled: boolean
  rule: string
  isDefault: boolean
  defaultRule: string
  repositories: string[]
}) {
  const id = useId()
  const [text, setText] = useState(rule)
  const [saved, setSaved] = useState(false)
  const { pending, error, run } = useRun()

  const save = (value: string) =>
    run(
      () => updatePullRuleAction({ rule: value }),
      () => {
        setText(value || defaultRule)
        setSaved(true)
      },
    )

  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <h2>{PULL_RULE.title}</h2>
        <p className="text-muted-foreground text-sm">{PULL_RULE.when}</p>
        <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 font-medium">
          {PULL_RULE.on}
          <Switch
            checked={enabled}
            disabled={pending}
            onChange={(event) => {
              const on = event.target.checked
              run(() => updatePullRuleAction({ enabled: on }))
            }}
          />
        </label>
        <p className="text-muted-foreground text-sm wrap-anywhere">
          {PULL_RULE.repos(repositories)}
        </p>
        <Disclosure
          title={PULL_RULE.label}
          description={isDefault ? PULL_RULE.standard : PULL_RULE.own}
          defaultOpen={Boolean(error)}
        >
          <Textarea
            id={id}
            aria-label={PULL_RULE.label}
            rows={5}
            className="h-auto"
            maxLength={4000}
            value={text}
            onChange={(event) => {
              setText(event.target.value)
              setSaved(false)
            }}
          />
          <p className="text-muted-foreground text-xs">{PULL_RULE.hint}</p>
          <FormStatus error={error} message={saved ? PULL_RULE.saved : null} />
          <div className="flex flex-wrap gap-2">
            <Button
              className={TARGET}
              disabled={pending}
              onClick={() => save(text)}
            >
              {PULL_RULE.save}
            </Button>
            <Button
              variant="outline"
              className={TARGET}
              disabled={pending || (isDefault && text === defaultRule)}
              onClick={() => save("")}
            >
              {PULL_RULE.reset}
            </Button>
          </div>
        </Disclosure>
      </CardContent>
    </Card>
  )
}
