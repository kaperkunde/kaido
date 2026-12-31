"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormStatus } from "@kaperkunde/ui/form-status"
import { Input, Select } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { useState } from "react"

import { updateReviewScheduleAction } from "@/lib/actions/review"
import { UI } from "@/lib/strings/review"

import { TARGET } from "./target"
import { useRun } from "./use-run"

type Frequency = keyof typeof UI.frequencies

export function ScheduleForm({
  schedule,
}: {
  schedule: {
    frequency: Frequency
    time: string
    weekday: number
    timezone: string
    by: keyof typeof UI.bys
    model: string | null
    models: string[]
  }
}) {
  const [value, setValue] = useState({
    frequency: schedule.frequency,
    time: schedule.time,
    weekday: schedule.weekday,
    timezone: schedule.timezone,
    model: schedule.model ?? "",
    by: schedule.by,
  })
  const [saved, setSaved] = useState(false)
  const { pending, error, run } = useRun()
  const set = (change: Partial<typeof value>) => {
    setValue({ ...value, ...change })
    setSaved(false)
  }
  const zones = Intl.supportedValuesOf("timeZone")

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        run(
          () => updateReviewScheduleAction(value),
          () => setSaved(true),
        )
      }}
    >
      <Field label={UI.run} htmlFor="frequency">
        <Select
          id="frequency"
          value={value.frequency}
          onChange={(event) =>
            set({ frequency: event.target.value as Frequency })
          }
        >
          {Object.entries(UI.frequencies).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </Select>
      </Field>
      {value.frequency === "weekly" && (
        <Field label={UI.weekday} htmlFor="weekday">
          <Select
            id="weekday"
            value={value.weekday}
            onChange={(event) => set({ weekday: Number(event.target.value) })}
          >
            {UI.weekdays.map((day, i) => (
              <option key={day} value={i}>
                {day}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {value.frequency !== "manual" && (
        <>
          <Field label={UI.at} htmlFor="time">
            <Input
              id="time"
              type="time"
              required
              value={value.time}
              onChange={(event) => set({ time: event.target.value })}
            />
          </Field>
          <Field label={UI.timezone} htmlFor="timezone">
            <Input
              id="timezone"
              list="timezones"
              required
              value={value.timezone}
              onChange={(event) => set({ timezone: event.target.value })}
            />
            <datalist id="timezones" suppressHydrationWarning>
              {zones.map((zone) => (
                <option key={zone} value={zone} />
              ))}
            </datalist>
          </Field>
        </>
      )}
      <Field
        label={UI.by}
        htmlFor="by"
        hint={value.by === "sessions" ? UI.bySessionsHint : undefined}
      >
        <Select
          id="by"
          value={value.by}
          onChange={(event) =>
            set({ by: event.target.value as keyof typeof UI.bys })
          }
        >
          {Object.entries(UI.bys).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </Select>
      </Field>
      {value.by === "api" && (
        <Field label={UI.model} htmlFor="model">
          <Select
            id="model"
            value={value.model}
            onChange={(event) => set({ model: event.target.value })}
          >
            <option value="">
              {UI.defaultModel}
              {schedule.models[0] ? ` · ${schedule.models[0]}` : ""}
            </option>
            {schedule.models.map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <FormStatus error={error} message={saved ? UI.saved : null} />
      <Button
        type="submit"
        className={`${TARGET} self-start`}
        disabled={pending}
      >
        {UI.save}
      </Button>
    </form>
  )
}
