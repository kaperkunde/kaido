import { createHash } from "node:crypto"

import type { Decision } from "@/lib/core/contracts/verdict"
import { landing, type DeliveryRepo } from "@/lib/core/fix/delivery"

/**
 * Names what a person saw before approving: the waiting verdict, what it
 * suggests, and for a fix where it would land. A verdict starts its name, so an
 * approval can tell its own earlier click from somebody else's.
 */
export function recommendationId(
  verdictId: string,
  recommended: Decision | null,
  repo: DeliveryRepo | null,
): string {
  const lands =
    recommended?.kind === "fix" && repo
      ? [landing(repo, recommended.delivery), repo.targetBranch]
      : null
  const hash = createHash("sha256")
    .update(JSON.stringify([recommended, lands]))
    .digest("hex")
  return `${verdictId}:${hash.slice(0, 16)}`
}

export const verdictOf = (id: string) => id.slice(0, id.lastIndexOf(":"))
