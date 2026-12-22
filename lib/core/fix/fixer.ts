import { fail } from "@kaperkunde/next-kit"

import type { Fixer } from "@/lib/core/contracts/fixer"
import { overrides } from "@/lib/core/overrides"

export function getFixer(): Fixer {
  if (overrides.fixer) return overrides.fixer
  // TODO(seam:fixer): the Claude Code cloud session fixer.
  const unbuilt = async () =>
    fail("UNAVAILABLE", "The fixer is not configured.")
  return {
    status: unbuilt,
    loginStart: unbuilt,
    loginFinish: unbuilt,
    start: unbuilt,
    poll: unbuilt,
    stop: unbuilt,
    archive: unbuilt,
  }
}
