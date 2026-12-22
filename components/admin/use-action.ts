"use client"

import type { ActionState } from "@kaperkunde/next-kit"
import { useState, useTransition } from "react"

/** Runs a bound `callAction` and keeps what it answered. */
export function useAction<I, T extends object>(
  action: (input: I) => Promise<ActionState<T>>,
) {
  const [pending, start] = useTransition()
  const [state, setState] = useState<ActionState<T>>({ status: "idle" })
  const run = (input: I, onOk?: (value: T) => void) =>
    start(async () => {
      const next = await action(input)
      setState(next)
      if (next.status === "ok") onOk?.(next)
    })
  return {
    run,
    pending,
    state,
    error: state.status === "error" ? state : undefined,
  }
}
