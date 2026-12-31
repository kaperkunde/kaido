"use client"

import { useRouter } from "next/navigation"
import { useEffect } from "react"

const AWAY_MS = 30_000

/**
 * On a home screen Kaido has no reload button, and a phone shows the page as it
 * was left, also hours later. So it loads what is new when somebody comes back.
 */
export function RefreshOnReturn() {
  const router = useRouter()
  useEffect(() => {
    if (!window.matchMedia("(display-mode: standalone)").matches) return
    let leftAt: number | null = null
    const change = () => {
      if (document.visibilityState === "hidden") {
        leftAt = Date.now()
        return
      }
      if (leftAt !== null && Date.now() - leftAt >= AWAY_MS) router.refresh()
      leftAt = null
    }
    document.addEventListener("visibilitychange", change)
    return () => document.removeEventListener("visibilitychange", change)
  }, [router])
  return null
}
