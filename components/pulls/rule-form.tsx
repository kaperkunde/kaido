"use client"

import { Button } from "@kaperkunde/ui/button"
import { Card, CardContent } from "@kaperkunde/ui/card"
import { Disclosure } from "@kaperkunde/ui/disclosure"
import { FormStatus } from "@kaperkunde/ui/form-status"
import { Input, Textarea } from "@kaperkunde/ui/input"
import { Switch } from "@kaperkunde/ui/switch"
import { useId, useState } from "react"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { useDraft } from "@/components/rules/use-draft"
import { updatePullRuleAction } from "@/lib/actions/pulls"
import { PULL_RULE } from "@/lib/strings/pulls"

type AppRule = { slug: string; name: string; rule: string }

/** What one app adds for its repositories. */
function AppRuleField({ app }: { app: AppRule }) {
  const [text, setText] = useDraft(app.rule)
  const [saved, setSaved] = useState(false)
  const { pending, error, run } = useRun()
  return (
    <Disclosure
      title={PULL_RULE.appLabel(app.name)}
      description={app.rule ? PULL_RULE.own : PULL_RULE.appNone}
      defaultOpen={Boolean(error)}
    >
      <Textarea
        aria-label={PULL_RULE.appLabel(app.name)}
        rows={4}
        className="h-auto"
        maxLength={4000}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          setSaved(false)
        }}
      />
      <p className="text-muted-foreground text-xs">{PULL_RULE.appHint}</p>
      <FormStatus error={error} message={saved ? PULL_RULE.saved : null} />
      <Button
        className={`${TARGET} self-start`}
        disabled={pending}
        onClick={() =>
          run(
            () => updatePullRuleAction({ app: app.slug, rule: text }),
            () => setSaved(true),
          )
        }
      >
        {PULL_RULE.save}
      </Button>
    </Disclosure>
  )
}

/** Turning it on is asked once more; turning it off is not. */
function JudgeSwitch({ on, care }: { on: boolean; care: boolean }) {
  const [asked, setAsked] = useState(false)
  const { pending, error, run } = useRun()
  const set = (mayMergeAndClose: boolean) => {
    setAsked(false)
    run(() => updatePullRuleAction({ mayMergeAndClose }))
  }
  return (
    <div className="flex flex-col gap-2">
      <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3">
        <span>
          <span className="block font-medium">{PULL_RULE.judge}</span>
          <span className="text-muted-foreground block text-xs">
            {PULL_RULE.judgeHint}
          </span>
        </span>
        <Switch
          checked={on}
          disabled={pending || !care}
          onChange={() => (on ? set(false) : setAsked(true))}
        />
      </label>
      {asked && !on && (
        <div
          role="group"
          className="bg-muted flex flex-col gap-2 rounded-lg p-3 text-sm"
        >
          <p>{PULL_RULE.judgeAsk}</p>
          <div className="flex flex-wrap gap-2">
            <Button className={TARGET} onClick={() => set(true)}>
              {PULL_RULE.judgeOn}
            </Button>
            <Button
              variant="outline"
              className={TARGET}
              onClick={() => setAsked(false)}
            >
              {PULL_RULE.judgeNo}
            </Button>
          </div>
        </div>
      )}
      <FormStatus error={error} message={null} />
    </div>
  )
}

function ScheduledCapField({
  limit,
  used,
  next,
}: {
  limit: number
  used: number
  next: string | null
}) {
  const id = useId()
  const [value, setValue] = useState(String(limit))
  const [saved, setSaved] = useState(false)
  const { pending, error, run } = useRun()
  const number = Number(value)
  const valid =
    value.trim() !== "" &&
    Number.isInteger(number) &&
    number >= 1 &&
    number <= 1000

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="font-medium">
        {PULL_RULE.scheduledLimit}
      </label>
      <p className="text-muted-foreground text-xs">{PULL_RULE.scheduledHint}</p>
      <p className="text-muted-foreground text-sm">
        {PULL_RULE.scheduledUsed(used, limit)}
        {next && <> {PULL_RULE.scheduledNext(next)}</>}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id={id}
          type="number"
          min={1}
          max={1000}
          step={1}
          value={value}
          onChange={(event) => {
            setValue(event.target.value)
            setSaved(false)
          }}
          className={`${TARGET} w-32`}
        />
        <Button
          className={TARGET}
          disabled={pending || !valid || number === limit}
          onClick={() =>
            run(
              () => updatePullRuleAction({ scheduledRunsPerDay: number }),
              () => setSaved(true),
            )
          }
        >
          {PULL_RULE.save}
        </Button>
      </div>
      <FormStatus error={error} message={saved ? PULL_RULE.saved : null} />
    </div>
  )
}

export function PullRuleForm({
  enabled,
  mayMergeAndClose,
  rule,
  isDefault,
  defaultRule,
  repositories,
  apps,
  scheduledRunsPerDay,
  scheduledRunsUsed,
  nextScheduledSlotAt,
}: {
  enabled: boolean
  mayMergeAndClose: boolean
  rule: string
  isDefault: boolean
  defaultRule: string
  repositories: string[]
  apps: AppRule[]
  scheduledRunsPerDay: number
  scheduledRunsUsed: number
  nextScheduledSlotAt: string | null
}) {
  const id = useId()
  const [text, setText] = useDraft(rule)
  const [saved, setSaved] = useState(false)
  const { pending, error, run } = useRun()

  const save = (value: string) =>
    run(
      () => updatePullRuleAction({ rule: value }),
      () => {
        if (!value) setText(null)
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
        <JudgeSwitch on={mayMergeAndClose} care={enabled} />
        <ScheduledCapField
          key={scheduledRunsPerDay}
          limit={scheduledRunsPerDay}
          used={scheduledRunsUsed}
          next={nextScheduledSlotAt}
        />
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
            rows={12}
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
        {apps.map((app) => (
          <AppRuleField key={app.slug} app={app} />
        ))}
      </CardContent>
    </Card>
  )
}
