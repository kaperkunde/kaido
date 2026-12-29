"use client"

import { Button, buttonVariants } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@kaperkunde/ui/menu"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { closeIssueAction, reopenIssueAction } from "@/lib/actions/review"
import { QUEUE, UI } from "@/lib/strings/review"

const REASONS = ["fixed", "wont_fix", "not_a_bug", "spam"] as const

export function CloseOrReopen({
  number,
  closed,
}: {
  number: number
  closed: boolean
}) {
  const { pending, error, run } = useRun()

  if (closed) {
    return (
      <div>
        <Button
          variant="outline"
          className={TARGET}
          disabled={pending}
          onClick={() => run(() => reopenIssueAction({ number }))}
        >
          {UI.reopen}
        </Button>
        <FormError error={error} />
      </div>
    )
  }
  return (
    <div>
      <Menu>
        <MenuTrigger
          className={`${buttonVariants({ variant: "outline" })} ${TARGET}`}
          disabled={pending}
        >
          {UI.closeIssue}
        </MenuTrigger>
        <MenuContent align="end">
          {REASONS.map((reason) => (
            <MenuItem
              key={reason}
              className="min-h-11 md:min-h-8"
              onClick={() => run(() => closeIssueAction({ number, reason }))}
            >
              {QUEUE.approve.close[reason]}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
      <FormError error={error} />
    </div>
  )
}
