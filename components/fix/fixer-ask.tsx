import { Button } from "@kaperkunde/ui/button"

import type { FixerAsk as Ask } from "@/lib/core/fix/ask"
import { ABANDON } from "@/lib/strings/fix"

/** The answer pressed, and what was typed beside it: no words are lost. */
export const withWords = (answer: string, typed: string) =>
  typed.trim() ? `${answer}\n\n${typed.trim()}` : answer

/**
 * What the fixer asks, with its answers as buttons and what each one leads to.
 * Without `onAnswer` it is only read. Untrusted: plain text only, and a button
 * sends no more than what is on it.
 */
export function FixerAsk({
  ask,
  disabled,
  onAnswer,
}: {
  ask: Ask
  disabled?: boolean
  onAnswer?: (answer: string) => void
}) {
  return (
    <div className="flex flex-col gap-3">
      <div>
        <p className="text-muted-foreground text-sm">{ABANDON.asks}</p>
        <p className="font-semibold break-words">{ask.question}</p>
        {ask.why && (
          <p className="text-sm break-words">
            {ABANDON.whyAsked}: {ask.why}
          </p>
        )}
      </div>
      {ask.answers.length > 0 && (
        <ul className="flex flex-col gap-3">
          {ask.answers.map(({ answer, then, recommended }, index) => {
            const words = (
              <>
                <span className="min-w-0 break-words">{answer}</span>
                {recommended && (
                  <span className="text-xs font-normal">
                    ({ABANDON.recommended})
                  </span>
                )}
              </>
            )
            return (
              <li key={index} className="flex flex-col gap-1">
                {onAnswer ? (
                  <Button
                    type="button"
                    variant={recommended ? undefined : "outline"}
                    className="h-auto min-h-11 w-full flex-wrap justify-start py-2 text-left whitespace-normal md:w-auto md:self-start"
                    disabled={disabled}
                    onClick={() => onAnswer(answer)}
                  >
                    {words}
                  </Button>
                ) : (
                  <p className="flex flex-wrap items-baseline gap-1 font-medium">
                    {words}
                  </p>
                )}
                {then && (
                  <p className="text-muted-foreground text-sm break-words">
                    {then}
                  </p>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/**
 * What the fixer did before it asked. It stands with the note, below the
 * answer, so that nobody takes it for the question. Untrusted: plain text only.
 */
export function AskContext({ ask }: { ask: Ask | null }) {
  if (!ask?.done) return null
  return (
    <div>
      <p className="text-muted-foreground text-sm">{ABANDON.done}</p>
      <p className="text-sm break-words">{ask.done}</p>
    </div>
  )
}
