import { OF_LIVE_APP } from "@/lib/core/apps/live"
import { Prisma } from "@/lib/generated/prisma/client"

const HAS_CARD = {
  verdicts: {
    some: { state: "awaiting_review", ask: { not: Prisma.DbNull } },
  },
} satisfies Prisma.IssueWhereInput

/**
 * The issues that wait for a person's decision or answer: what Triage lists,
 * and the only thing a count badge may show. One is there only once it says
 * what it is about, what is asked and what is recommended
 * (`lib/core/review/card.ts`), or asks for its app.
 */
export function waitingForYou(orgId: string) {
  return {
    ...OF_LIVE_APP,
    orgId,
    status: "waiting_review",
    // Not a bare OR: the part above has one of its own.
    AND: {
      OR: [{ appUndecided: true }, HAS_CARD],
    },
  } satisfies Prisma.IssueWhereInput
}

/**
 * Those that will, once Kaido has written down what it asks. Nobody can act on
 * one yet, so no count has it, but it is never out of sight.
 */
export const beingPrepared = (orgId: string) =>
  ({
    ...OF_LIVE_APP,
    orgId,
    status: "waiting_review",
    appUndecided: false,
    NOT: HAS_CARD,
  }) satisfies Prisma.IssueWhereInput
