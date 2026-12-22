import { getDb } from "@/lib/db"

import { RunButton } from "./run-button"

export type RunReviewerButtonProps = {
  orgId: string
  /** Review only this issue. */
  issueId?: string
}

/** Starts a review now (screens 02, 03f, 07). */
export async function RunReviewerButton({
  orgId,
  issueId,
}: RunReviewerButtonProps) {
  if (!issueId) return <RunButton />
  const issue = await getDb().issue.findFirst({
    where: { id: issueId, orgId },
    select: { number: true },
  })
  return issue ? <RunButton number={issue.number} /> : null
}
