"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { useRouter } from "next/navigation"
import { useState, useSyncExternalStore, useTransition } from "react"

import { setFixerPauseAction } from "@/lib/actions/fix"

export function PauseButton({
  paused,
  label,
  pending: busy,
}: {
  /** What a press asks for. */
  paused: boolean
  label: string
  pending: string
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string>()
  return (
    <div className="flex flex-col gap-1">
      <Button
        variant="outline"
        size="lg"
        className="min-h-11"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await setFixerPauseAction({ paused })
            setError(result.status === "error" ? result.error : undefined)
            router.refresh()
          })
        }
      >
        {pending ? busy : label}
      </Button>
      <FormError error={error} />
    </div>
  )
}

const never = () => () => {}

/** "23:00" on the reader's own clock, with the day when it is not today. */
export function ClockTime({ at }: { at: string }) {
  const here = useSyncExternalStore(
    never,
    () => true,
    () => false,
  )
  const date = new Date(at)
  const now = new Date()
  const today = here && date.toDateString() === now.toDateString()
  const text = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    // A week away, the day's name alone would mean the wrong one.
    ...(today
      ? {}
      : Math.abs(date.getTime() - now.getTime()) < 6 * 24 * 60 * 60_000
        ? { weekday: "short" }
        : { day: "numeric", month: "short" }),
    // Until the page runs, only the server's clock is known.
    ...(here ? {} : { timeZone: "UTC", timeZoneName: "short" }),
  }).format(date)
  return <time dateTime={at}>{text}</time>
}
