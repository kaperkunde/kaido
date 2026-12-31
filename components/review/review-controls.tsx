"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormStatus } from "@kaperkunde/ui/form-status"
import { Switch } from "@kaperkunde/ui/switch"
import { useState } from "react"

import {
  runReviewerAction,
  setReviewOnArrivalAction,
} from "@/lib/actions/review"
import { NEXT, TRIAGE_STAGE, UI } from "@/lib/strings/review"

import { ModelStopped } from "./model-stopped"
import { NextReview } from "./next-review"
import { TARGET } from "./target"
import { useRun } from "./use-run"

/** Narrow enough for the three to stay in one line on a phone. */
const PART = `${TARGET} relative px-2.5 focus-visible:z-10 md:px-3`

/**
 * Triage in one line, above the issues: start it, say when it runs next,
 * and whether new issues wait for that. What it decides to fix goes to the fixer.
 */
export function ReviewControls({
  schedule,
}: {
  schedule: {
    nextAt: string | null
    nextByHand: boolean
    onArrival: boolean
    configured: boolean
    off: string | null
    queued: number
    stopped: { message: string; since: string } | null
  }
}) {
  const { pending, error, run } = useRun()
  const [message, setMessage] = useState<string | null>(null)
  return (
    <section
      aria-label={TRIAGE_STAGE}
      className="flex flex-wrap items-center gap-x-3 gap-y-1"
    >
      <p className="text-muted-foreground">
        {TRIAGE_STAGE} · {NEXT.queued(schedule.queued)}
      </p>
      <div role="group" aria-label={TRIAGE_STAGE} className="flex max-w-full">
        <Button
          variant="outline"
          className={`${PART} rounded-r-none`}
          title={UI.runReviewer}
          disabled={pending || !schedule.configured}
          onClick={() => {
            setMessage(null)
            run(
              () => runReviewerAction({}),
              ({ queued }) => setMessage(UI.reviewing(queued)),
            )
          }}
        >
          {NEXT.run}
        </Button>
        <NextReview
          schedule={schedule}
          className={`${PART} -ml-px rounded-none`}
        />
        <label
          title={UI.onArrivalHint}
          className={`${PART} border-border rounded-r-control-md text-control-md font-control -ml-px flex cursor-pointer items-center gap-2 border whitespace-nowrap`}
        >
          {NEXT.arrival}
          <Switch
            aria-label={UI.onArrival}
            checked={schedule.onArrival}
            disabled={pending}
            onChange={(event) => {
              const enabled = event.target.checked
              setMessage(null)
              run(() => setReviewOnArrivalAction({ enabled }))
            }}
          />
        </label>
      </div>
      {schedule.off && (
        <p className="text-warning w-full text-sm">{schedule.off}</p>
      )}
      <ModelStopped stopped={schedule.stopped} />
      <FormStatus error={error} message={message} className="w-full" />
    </section>
  )
}
