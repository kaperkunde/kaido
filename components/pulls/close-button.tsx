"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { closePullAction } from "@/lib/actions/pulls"
import { CLOSE } from "@/lib/strings/pulls"

import type { PullRow } from "./pull-cards"

/** Closes it without a merge, at one press. It can be opened again. */
export function CloseButton({
  pull: { repoId, number, head, closeOlder },
}: {
  pull: PullRow
}) {
  const { pending, error, run } = useRun()
  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        variant={closeOlder ? "outline" : "default"}
        className={`${TARGET} self-stretch md:self-start`}
        disabled={pending}
        onClick={() => run(() => closePullAction({ repoId, number, head }))}
      >
        {pending ? CLOSE.closing : CLOSE.button}
      </Button>
      <FormError error={error} />
    </div>
  )
}
