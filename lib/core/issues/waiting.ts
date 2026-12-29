import { issuesIn } from "@/lib/core/state/read"
import type { Db } from "@/lib/db"

/**
 * The issues that need a person now: what the list shows on top, and the only
 * thing a count badge may show. One whose pull request is what waits is not
 * among them, as that has a card, and a count, of its own.
 */
export async function waitingForYou(
  db: Db,
  orgId: string,
  now = new Date(),
): Promise<string[]> {
  const states = await issuesIn(db, orgId, ["needs_you"], now)
  return [...states].filter(([, { pull }]) => !pull).map(([id]) => id)
}
