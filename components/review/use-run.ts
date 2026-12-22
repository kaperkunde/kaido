"use client"

import type { ActionState } from "@kaperkunde/next-kit"
import { useState, useTransition } from "react"

/** Calls a bound action from a button, keeping its error to show. */
export function useRun() {
  const [pending, start] = useTransition()
  const [error, setError] = useState<string | null>(null)

  function run<T extends object>(
    call: () => Promise<ActionState<T>>,
    done?: (result: T) => void,
  ) {
    start(async () => {
      const state = await call()
      if (state.status === "error") setError(state.error)
      else {
        setError(null)
        if (state.status === "ok") done?.(state)
      }
    })
  }

  return { pending, error, run }
}
