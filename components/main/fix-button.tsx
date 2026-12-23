"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { useState } from "react"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { setVerdictAction } from "@/lib/actions/review"
import { MAIN } from "@/lib/strings/main"

/** Sends the issue to the fixer. A fix that merges by itself is asked twice. */
export function FixButton({
  number,
  repoId,
  mergesInto,
}: {
  number: number
  repoId: string
  mergesInto: string | null
}) {
  const [asked, setAsked] = useState(false)
  const { pending, error, run } = useRun()
  const fix = () => {
    setAsked(false)
    run(() => setVerdictAction({ number, decision: { kind: "fix", repoId } }))
  }
  return (
    <div className="flex flex-col gap-1">
      {asked ? (
        <div className="flex flex-wrap gap-2">
          <Button className={TARGET} onClick={fix}>
            {MAIN.confirmMerge(mergesInto ?? "")}
          </Button>
          <Button
            variant="outline"
            className={TARGET}
            onClick={() => setAsked(false)}
          >
            {MAIN.cancel}
          </Button>
        </div>
      ) : (
        <Button
          className={`${TARGET} self-stretch md:self-start`}
          disabled={pending}
          onClick={() => (mergesInto ? setAsked(true) : fix())}
        >
          {pending ? MAIN.fixing : MAIN.fix}
        </Button>
      )}
      <FormError error={error} />
    </div>
  )
}
