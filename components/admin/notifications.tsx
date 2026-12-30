"use client"

import { Button } from "@kaperkunde/ui/button"
import { Card, CardContent } from "@kaperkunde/ui/card"
import { FormError, FormStatus } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { SwitchRow } from "@kaperkunde/ui/switch"
import { useState } from "react"

import { updateNotificationSettingsAction } from "@/lib/actions/notifications"
import type { AdminEvent } from "@/lib/core/admin-mail/events"
import { EVENT_GROUPS, EVENTS, NOTIFICATIONS } from "@/lib/strings/admin-mail"

import { useAction } from "./use-action"

/** The switch saves as it is turned, the time with its button. */
export function DailyForm({
  daily,
}: {
  daily: { on: boolean; time: string; timezone: string }
}) {
  const { run, pending, error } = useAction(updateNotificationSettingsAction)
  const [time, setTime] = useState(daily.time)
  const [timezone, setTimezone] = useState(daily.timezone)
  const [saved, setSaved] = useState(false)
  return (
    <Card className="max-w-xl">
      <CardContent className="flex flex-col gap-3">
        <div className="-mx-4">
          <SwitchRow
            key={String(daily.on)}
            id="daily"
            label={NOTIFICATIONS.daily}
            description={NOTIFICATIONS.dailyHint}
            defaultChecked={daily.on}
            disabled={pending}
            onChange={(event) => {
              setSaved(false)
              run({ daily: event.target.checked })
            }}
          />
        </div>
        {daily.on && (
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault()
              run({ time, timezone }, () => setSaved(true))
            }}
          >
            <Field label={NOTIFICATIONS.at} htmlFor="time">
              <Input
                id="time"
                type="time"
                required
                value={time}
                onChange={(event) => {
                  setTime(event.target.value)
                  setSaved(false)
                }}
              />
            </Field>
            <Field label={NOTIFICATIONS.timezone} htmlFor="timezone">
              <Input
                id="timezone"
                list="timezones"
                required
                value={timezone}
                onChange={(event) => {
                  setTimezone(event.target.value)
                  setSaved(false)
                }}
              />
              <datalist id="timezones" suppressHydrationWarning>
                {Intl.supportedValuesOf("timeZone").map((zone) => (
                  <option key={zone} value={zone} />
                ))}
              </datalist>
            </Field>
            <Button
              type="submit"
              className="min-h-11 self-start"
              disabled={pending}
            >
              {NOTIFICATIONS.save}
            </Button>
          </form>
        )}
        <FormStatus
          error={error?.error}
          message={saved ? NOTIFICATIONS.saved : null}
        />
      </CardContent>
    </Card>
  )
}

/** Each switch saves as it is turned. */
export function EventSwitches({ on }: { on: AdminEvent[] }) {
  const { run, pending, error } = useAction(updateNotificationSettingsAction)
  return (
    <section className="flex max-w-xl flex-col gap-3">
      <div>
        <h2>{NOTIFICATIONS.events}</h2>
        <p className="text-muted-foreground text-sm">
          {NOTIFICATIONS.eventsHint}
        </p>
      </div>
      <FormError error={error?.error} />
      {EVENT_GROUPS.map(({ title, events }) => (
        <Card key={title}>
          <CardContent>
            <h3 className="font-semibold">{title}</h3>
            <div className="-mx-4 flex flex-col">
              {events.map((event) => (
                <SwitchRow
                  key={`${event}-${on.includes(event)}`}
                  id={event}
                  label={EVENTS[event].label}
                  description={EVENTS[event].hint}
                  defaultChecked={on.includes(event)}
                  disabled={pending}
                  onChange={({ target }) =>
                    run(
                      target.checked
                        ? { turnOn: [event] }
                        : { turnOff: [event] },
                    )
                  }
                />
              ))}
            </div>
          </CardContent>
        </Card>
      ))}
    </section>
  )
}
