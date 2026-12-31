"use client"

import { useEffect, useState } from "react"

const EVENT = "kaido:announce"
const SHOWN_MS = 4000

/**
 * A short confirmation that outlives what was pressed: a dialog that closes,
 * a button that goes with the new state.
 */
export function announce(message: string) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: message }))
}

/** Where announcements show. Once, in the shell. */
export function Announcer() {
  const [message, setMessage] = useState("")
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const show = (event: Event) => {
      clearTimeout(timer)
      setMessage((event as CustomEvent<string>).detail)
      timer = setTimeout(() => setMessage(""), SHOWN_MS)
    }
    window.addEventListener(EVENT, show)
    return () => {
      clearTimeout(timer)
      window.removeEventListener(EVENT, show)
    }
  }, [])
  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-4 bottom-[calc(5rem+var(--edge-bottom))] z-60 flex justify-center md:bottom-4"
    >
      {message && (
        <p className="border-border bg-card rounded-card border px-4 py-3 text-sm font-medium shadow-lg">
          {message}
        </p>
      )}
    </div>
  )
}
