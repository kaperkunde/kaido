"use client"

import { buttonVariants } from "@kaperkunde/ui/button"
import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@kaperkunde/ui/menu"
import { useState } from "react"

import { TARGET } from "@/components/review/target"
import { useRun } from "@/components/review/use-run"
import { setIssueConfidentialAction } from "@/lib/actions/review"
import { UI } from "@/lib/strings/review"
import { confidentialCopy } from "@/lib/strings/trust"

/** What is seldom done to an issue. */
export function MoreMenu({
  number,
  confidential,
}: {
  number: number
  confidential: boolean
}) {
  const { pending, error, run } = useRun()
  const [refused, setRefused] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  function change() {
    if (confidential && !window.confirm(confidentialCopy.takeOffConfirm)) return
    setNote(null)
    run(
      () =>
        setIssueConfidentialAction({
          numbers: [number],
          confidential: !confidential,
        }),
      ({ issues: [issue] }) => {
        setRefused(issue?.error ?? null)
        const told = [
          issue?.told.length ? confidentialCopy.told(issue.told) : null,
          issue?.notYetTold.length
            ? confidentialCopy.notYetTold(issue.notYetTold)
            : null,
        ].filter(Boolean)
        setNote(told.join(" ") || null)
      },
    )
  }

  return (
    <div>
      <Menu>
        <MenuTrigger
          className={`${buttonVariants({ variant: "outline" })} ${TARGET}`}
          disabled={pending}
        >
          {UI.more}
        </MenuTrigger>
        <MenuContent align="end">
          <MenuItem className="min-h-11 md:min-h-8" onClick={change}>
            {confidential ? confidentialCopy.takeOff : confidentialCopy.make}
          </MenuItem>
        </MenuContent>
      </Menu>
      <FormNote message={note} />
      <FormError error={error ?? refused} />
    </div>
  )
}
