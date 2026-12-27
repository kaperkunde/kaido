"use client"

import { Button, ButtonLink } from "@kaperkunde/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@kaperkunde/ui/dialog"
import { FormError } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { useId, useState } from "react"

import { ClockTime } from "@/components/fix/pause-button"
import { announce } from "@/components/shared/announcer"
import { setNextReviewAction } from "@/lib/actions/review"
import { paths } from "@/lib/core/urls"
import { NEXT } from "@/lib/strings/review"

import { TARGET } from "./target"
import { useRun } from "./use-run"

const HOUR_MS = 60 * 60 * 1000

/** What a datetime-local field takes: the reader's own clock. */
const wallClock = (at: Date) =>
  new Date(at.getTime() - at.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16)

/** Says when the next run is planned; a press plans another time, once. */
export function NextReview({
  schedule: { nextAt, nextByHand, onArrival },
  className = TARGET,
}: {
  schedule: { nextAt: string | null; nextByHand: boolean; onArrival: boolean }
  /** The button's, where it stands in a group. */
  className?: string
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState("")
  const { pending, error, run } = useRun()

  function show() {
    // The next whole hour that is at least one away.
    const hour = Math.ceil(Date.now() / HOUR_MS + 1) * HOUR_MS
    setValue(wallClock(new Date(nextByHand && nextAt ? nextAt : hour)))
    setOpen(true)
  }
  const plan = (at: string | null) =>
    run(
      () => setNextReviewAction({ at }),
      () => {
        setOpen(false)
        announce(at ? NEXT.planned : NEXT.cleared)
      },
    )

  return (
    <>
      <Button
        variant="outline"
        className={className}
        title={NEXT.title}
        aria-haspopup="dialog"
        onClick={show}
      >
        <span>
          {NEXT.next}: {nextAt ? <ClockTime at={nextAt} /> : NEXT.none}
        </span>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>{NEXT.title}</DialogTitle>
          <DialogDescription>
            {NEXT.hint} {onArrival && NEXT.onArrival}
          </DialogDescription>
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault()
              const at = new Date(value)
              if (!Number.isNaN(at.getTime())) plan(at.toISOString())
            }}
          >
            <Field label={NEXT.at} htmlFor={id}>
              <Input
                id={id}
                type="datetime-local"
                required
                className="min-h-11 md:min-h-9"
                value={value}
                onChange={(event) => setValue(event.target.value)}
              />
            </Field>
            <FormError error={error} />
            <DialogFooter className="items-center">
              <ButtonLink
                href={paths.rules()}
                variant="link"
                className={`${TARGET} mr-auto`}
              >
                {NEXT.edit}
              </ButtonLink>
              {nextByHand && (
                <Button
                  variant="outline"
                  className={TARGET}
                  disabled={pending}
                  onClick={() => plan(null)}
                >
                  {NEXT.clear}
                </Button>
              )}
              <Button type="submit" className={TARGET} disabled={pending}>
                {NEXT.save}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
