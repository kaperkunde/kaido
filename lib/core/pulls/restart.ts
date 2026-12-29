import { NOT_OUTSIDE } from "@/lib/core/fix/waits"

/** Queued for a new session, as if none had been there. */
export const FROM_THE_START = {
  state: "queued",
  attempts: 0,
  checkingAt: null,
  limitedAt: null,
  heardAt: null,
  blockedOn: null,
  error: null,
  ...NOT_OUTSIDE,
} as const
