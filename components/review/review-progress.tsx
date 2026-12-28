"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { useRouter } from "next/navigation"
import { useEffect } from "react"

import { Pill } from "@/components/shared/pill"
import { reviewIssueAction } from "@/lib/actions/review"
import type { ReviewProgress as Progress } from "@/lib/core/review/progress"
import { PROGRESS } from "@/lib/strings/review"

import { TARGET } from "./target"
import { underWay } from "./under-way"
import { useRun } from "./use-run"

const BUSY_MS = 5_000
const QUIET_MS = 30_000

/**
 * What the AI issue reviewer is doing with a new issue, and a button that
 * starts it where no run has the issue in hand yet.
 */
export function ReviewProgress({
  number,
  review,
}: {
  number: number
  review: Progress
}) {
  const { pending, error, run } = useRun()
  if (pending || review.state === "running") {
    return (
      <span role="status">
        <Pill tone="primary">{PROGRESS.running}</Pill>
      </span>
    )
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="text-muted-foreground text-xs">
        {review.state === "scheduled" && review.at ? (
          <time
            dateTime={review.at}
            title={new Date(review.at).toUTCString()}
            suppressHydrationWarning
          >
            {PROGRESS.scheduled(new Date(review.at), new Date())}
          </time>
        ) : review.state === "scheduled" ? null : (
          PROGRESS[review.state]
        )}
      </span>
      {/* Also for "soon": it can wait there for as long as another run takes. */}
      {review.state !== "off" && (
        // Above the link that covers a card in a list.
        <Button
          variant="outline"
          size="sm"
          className={`${TARGET} relative z-10`}
          onClick={() => run(() => reviewIssueAction({ number }))}
        >
          {PROGRESS.now}
        </Button>
      )}
      <FormError error={error} />
    </span>
  )
}

/** Keeps a page with new issues up to date. Once a page, not once a row. */
export function ReviewRefresh({
  reviews,
  soon = false,
}: {
  reviews: (Progress | null | undefined)[]
  /** Something else on it is about to change. */
  soon?: boolean
}) {
  const router = useRouter()
  const every = reviews.some(underWay)
    ? BUSY_MS
    : soon || reviews.some(Boolean)
      ? QUIET_MS
      : null
  useEffect(() => {
    if (!every) return
    const timer = setInterval(() => {
      if (!document.hidden) router.refresh()
    }, every)
    return () => clearInterval(timer)
  }, [every, router])
  return null
}
