"use client"

import { Button } from "@kaperkunde/ui/button"
import { useState } from "react"

import { common } from "@/lib/strings/admin"

/** Asks once more before doing something that cannot be undone. */
export function ConfirmButton({
  label,
  onConfirm,
  disabled,
}: {
  label: string
  onConfirm: () => void
  disabled?: boolean
}) {
  const [asked, setAsked] = useState(false)
  return (
    <Button
      type="button"
      size="lg"
      variant={asked ? "destructive" : "destructive-soft"}
      className="relative z-10"
      disabled={disabled}
      onBlur={() => setAsked(false)}
      onClick={() => {
        if (asked) onConfirm()
        setAsked(!asked)
      }}
    >
      {asked ? common.confirm : label}
    </Button>
  )
}
