"use client"

import { useRouter } from "next/navigation"
import { useEffect } from "react"

import type { ReviewProgress as Progress } from "@/lib/core/review/progress"

const BUSY_MS = 5_000
const QUIET_MS = 30_000

/** A run has the issue in hand, or starts by itself in a moment. */
const underWay = (review: Progress | null | undefined) =>
  review?.state === "running" || review?.state === "soon"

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
