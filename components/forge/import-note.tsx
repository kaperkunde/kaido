"use client"

import { FormError, FormNote } from "@kaperkunde/ui/form-status"
import { useRouter } from "next/navigation"
import { useEffect } from "react"

import { forgeCopy } from "@/lib/strings/forge"

const EVERY_MS = 3000

/** A repository's first import: under way, or what went wrong with it. */
export function ImportNote({
  importing,
  error,
}: {
  importing: boolean
  error: string | null
}) {
  const router = useRouter()
  useEffect(() => {
    if (!importing) return
    const timer = setInterval(() => router.refresh(), EVERY_MS)
    return () => clearInterval(timer)
  }, [importing, router])

  if (error) return <FormError error={error} />
  if (!importing) return null
  return (
    <div role="status" className="w-full">
      <FormNote message={forgeCopy.importing} />
    </div>
  )
}
