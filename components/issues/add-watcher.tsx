"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Input } from "@kaperkunde/ui/input"
import { useId, useState } from "react"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { addWatcherAction } from "@/lib/actions/review"
import { WATCH } from "@/lib/strings/review"

/** Somebody who gets the issue's updates by email. */
export function AddWatcher({ number }: { number: number }) {
  const id = useId()
  const [email, setEmail] = useState("")
  const [said, setSaid] = useState("")
  const { pending, error, run } = useRun()

  return (
    <form
      className="mt-3 flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        setSaid("")
        run(
          () => addWatcherAction({ number, email }),
          ({ already }) => {
            setEmail("")
            setSaid(already ? WATCH.already : WATCH.added)
          },
        )
      }}
    >
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          type="email"
          aria-label={WATCH.email}
          aria-describedby={`${id}-hint`}
          placeholder={WATCH.email}
          required
          maxLength={254}
          autoComplete="off"
          className={TARGET}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
        <Button
          type="submit"
          variant="outline"
          className={TARGET}
          disabled={pending}
        >
          {WATCH.add}
        </Button>
      </div>
      <p id={`${id}-hint`} className="text-muted-foreground text-xs">
        {WATCH.hint}
      </p>
      <FormError error={error} />
      <p role="status" className="text-sm empty:hidden">
        {said}
      </p>
    </form>
  )
}
