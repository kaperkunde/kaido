import { useState } from "react"

/**
 * The text of a form: what somebody typed, or else what is stored. An undo
 * changes the stored text under an open form, whose next save would else put
 * the undone one back.
 */
export function useDraft(stored: string) {
  const [draft, setDraft] = useState<string | null>(null)
  const [seen, setSeen] = useState(stored)
  if (seen !== stored) {
    setSeen(stored)
    // Saved by now. What was typed beside that stays.
    if (draft?.trim() === stored.trim()) setDraft(null)
  }
  return [draft ?? stored, setDraft] as const
}
