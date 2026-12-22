import { Placeholder } from "@/components/shared/placeholder"

export type RunReviewerButtonProps = {
  orgId: string
  /** Review only this issue. */
  issueId?: string
}

/** Starts a review now (screens 02, 03f, 07). */
// TODO(seam:review)
export function RunReviewerButton(_props: RunReviewerButtonProps) {
  return <Placeholder label="Run reviewer" />
}
