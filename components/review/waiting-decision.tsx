import type { z } from "zod"

import type { getIssue } from "@/lib/core/actions/review"

import { DecisionCard, type RepoLanding } from "./decision-card"

/** What waits for a person on one issue: the card of the list, on its page. */
export function WaitingDecision({
  detail: { issue, awaiting, fixRepos, readRepos },
  repos,
}: {
  detail: Pick<
    z.output<typeof getIssue.output>,
    "issue" | "awaiting" | "fixRepos" | "readRepos"
  >
  repos: RepoLanding
}) {
  // Without an app there is one question, and it has a card of its own.
  if (!awaiting || issue.appUndecided) return null
  return (
    <DecisionCard
      // A question that arrives later starts afresh.
      key={awaiting.recommendation}
      onPage
      repos={repos}
      item={{
        ...issue,
        ...awaiting,
        reasoning: awaiting.reasoning,
        byRules: awaiting.byRules,
        appChoice: null,
        fixRepos,
        readRepos,
      }}
    />
  )
}
