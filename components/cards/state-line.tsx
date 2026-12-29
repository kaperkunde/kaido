"use client"

import { cn } from "@kaperkunde/ui/cn"
import { useSyncExternalStore } from "react"

import type { StateName, StateView } from "@/lib/core/state/types"
import { shortTime } from "@/lib/core/state/since"

const DOTS: Record<StateName, string> = {
  triage: "bg-primary",
  needs_you: "bg-[#c97a00]",
  fixing: "bg-primary",
  waiting: "border-2 border-[#8f99b3]",
  on_hold: "border-2 border-[#8f99b3]",
  done: "bg-success",
}

const MINUTE = 60_000
const subscribe = (change: () => void) => {
  const timer = setInterval(change, MINUTE)
  return () => clearInterval(timer)
}

/** "● Fixer needs you · 2 h": what it is at, why, and for how long. */
export function StateLine({
  state,
  className,
}: {
  state: StateView
  className?: string
}) {
  const now = useSyncExternalStore(
    subscribe,
    () => Math.floor(Date.now() / MINUTE),
    () => Math.floor(Date.now() / MINUTE),
  )
  const since = state.since && shortTime(new Date(state.since), now * MINUTE)
  return (
    <p
      className={cn(
        "text-muted-foreground flex items-baseline gap-2 text-sm",
        className,
      )}
    >
      <span
        aria-hidden
        className={cn("size-2.5 flex-none rounded-full", DOTS[state.state])}
      />
      <span className="min-w-0 wrap-anywhere">
        <strong className="text-foreground font-semibold">{state.title}</strong>
        {state.says && ` · ${state.says}`}
        {since && (
          <time dateTime={state.since!} suppressHydrationWarning>
            {` · ${since}`}
          </time>
        )}
      </span>
    </p>
  )
}
