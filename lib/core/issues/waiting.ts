import { OF_LIVE_APP } from "@/lib/core/apps/live"
import type { Prisma } from "@/lib/generated/prisma/client"

/**
 * The issues that wait for a person's decision or answer: what Triage lists,
 * and the only thing a count badge may show.
 */
export function waitingForYou(orgId: string) {
  return {
    ...OF_LIVE_APP,
    orgId,
    status: "waiting_review",
  } satisfies Prisma.IssueWhereInput
}
