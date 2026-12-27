import type { AskDraft } from "@/lib/core/contracts/ask"
import { ABANDON } from "@/lib/strings/fix"
import { CARD } from "@/lib/strings/review"

/** The answer pressed, and what was typed beside it: no words are lost. */
export const withWords = (answer: string, typed: string) =>
  typed.trim() ? `${answer}\n\n${typed.trim()}` : answer

/**
 * What a run asked, to read: its answers are buttons only on the card of the
 * issue. Untrusted: plain text only.
 */
export function FixerAsk({ ask }: { ask: AskDraft }) {
  const answers = [ask.recommended, ...(ask.options ?? [])].filter(
    (option) => option !== undefined,
  )
  return (
    <div className="flex flex-col gap-1">
      <p className="text-muted-foreground text-sm">{ABANDON.asks}</p>
      <p className="font-semibold break-words">{ask.question}</p>
      {ask.why && (
        <p className="text-sm break-words">
          {ABANDON.whyAsked}: {ask.why}
        </p>
      )}
      {answers.length > 0 && (
        <ul className="list-disc pl-5 text-sm">
          {answers.map((option, index) => (
            <li key={index} className="break-words">
              <span className="font-medium">
                {option.answer ?? CARD.action[option.action]}
              </span>
              {option === ask.recommended && ` (${ABANDON.recommended})`}
              {option.then && `: ${option.then}`}
            </li>
          ))}
        </ul>
      )}
      {ask.done && (
        <p className="text-sm break-words">
          {ABANDON.done}: {ask.done}
        </p>
      )}
    </div>
  )
}
