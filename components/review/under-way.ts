import type { ReviewProgress } from "@/lib/core/review/progress"

/**
 * A run has the issue in hand, or starts by itself in a moment. In a file of
 * its own: a server component cannot call what a "use client" file exports.
 */
export const underWay = (review: ReviewProgress | null | undefined) =>
  review?.state === "running" || review?.state === "soon"
