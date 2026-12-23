"use client"

import { useRouter } from "next/navigation"
import { useEffect } from "react"

const EVERY_MS = 5000

/**
 * Shows what is stored now without a reload, while somebody looks. It never
 * asks the forge.
 */
export function KeepFresh() {
  const router = useRouter()
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") router.refresh()
    }
    const timer = setInterval(refresh, EVERY_MS)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [router])
  return null
}
