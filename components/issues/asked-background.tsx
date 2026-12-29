import { FixerAsk } from "@/components/fix/fixer-ask"
import { FixerNote } from "@/components/fix/fixer-words"
import type { AskDraft } from "@/lib/core/contracts/ask"
import type { FixStep } from "@/lib/generated/prisma/enums"
import { BACKGROUND } from "@/lib/strings/cards"

/**
 * What stands behind the question on the card: triage's reasons, and what the
 * fixer wrote. Their own words: plain text only.
 */
export function AskedBackground({
  reasoning,
  question,
  ask,
  fixerNote,
  fixerNoteStep,
}: {
  reasoning: string | null
  /** The fixer asks it. */
  question: boolean
  ask: AskDraft | null
  fixerNote: string | null
  fixerNoteStep: FixStep | null
}) {
  if (!reasoning && !fixerNote) return null
  return (
    <section className="border-border bg-card rounded-card flex flex-col gap-2 border p-4">
      <h2>{BACKGROUND}</h2>
      {reasoning && (
        <p className="wrap-anywhere whitespace-pre-wrap">{reasoning}</p>
      )}
      {question && ask && <FixerAsk ask={ask} />}
      <FixerNote
        note={fixerNote}
        step={fixerNoteStep}
        question={question}
        folded={question && ask !== null}
      />
    </section>
  )
}
