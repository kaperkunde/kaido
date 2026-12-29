import { fixerConfigured } from "@/lib/core/fix/fixer"
import { pauseView } from "@/lib/core/fix/usage"
import { getDb } from "@/lib/db"
import { requireAdmin } from "@/lib/server/session"
import { LIMIT } from "@/lib/strings/fix"

import { PauseButton } from "./pause-button"

/** Pauses the queue by hand. Nothing while it is paused already. */
export async function PauseFixes() {
  await requireAdmin()
  const db = getDb()
  if (!(await fixerConfigured(db)) || (await pauseView(db, new Date()))) {
    return null
  }
  return <PauseButton paused label={LIMIT.pause} pending={LIMIT.pausing} />
}
