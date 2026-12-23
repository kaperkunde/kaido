import type { FixStep } from "@/lib/generated/prisma/enums"
import { ABANDON, COMMENTS, REPRODUCE } from "@/lib/strings/fix"

/** Longer than this opens in place. */
const LONG = 600
const LONG_LINES = 10

/** The end of a long note, where the question is: the last line. */
function ending(note: string): string {
  const last = note.trimEnd().split("\n").at(-1) ?? ""
  return last.length > LONG / 2 ? `…${last.slice(-LONG / 2)}` : last
}

/** A session's own words. Untrusted: plain text only. */
export function FixerNote({
  note,
  step,
  question = false,
  folded = false,
}: {
  note: string | null
  /** Which session wrote it. */
  step: FixStep | null
  /** The fixer waits for an answer to it. */
  question?: boolean
  /** The question is shown apart from it. */
  folded?: boolean
}) {
  if (!note) return null
  const long = note.length > LONG || note.split("\n").length > LONG_LINES
  const whole = <p className="break-words whitespace-pre-wrap">{note}</p>
  const inPlace = (
    <details>
      <summary className="flex min-h-11 cursor-pointer items-center underline md:min-h-8">
        {ABANDON.whole}
      </summary>
      {whole}
    </details>
  )
  if (folded) return inPlace
  return (
    <div>
      <p className="text-muted-foreground text-sm">
        {question
          ? ABANDON.asks
          : step === "reproduce"
            ? REPRODUCE.said
            : ABANDON.said}
      </p>
      {long ? (
        <>
          {inPlace}
          <p className="break-words whitespace-pre-wrap">{ending(note)}</p>
        </>
      ) : (
        whole
      )}
    </div>
  )
}

/** Where a comment for the fixer has got to. */
export function CommentDelivery({
  sentTo,
  failed,
}: {
  sentTo: number[]
  failed: number[]
}) {
  return (
    <p className="text-muted-foreground text-xs">
      {sentTo.length > 0 && <span>{COMMENTS.sent(sentTo)}. </span>}
      {failed.length > 0 && <span>{COMMENTS.failed(failed)}. </span>}
      {sentTo.length === 0 && (
        <span>
          {failed.length > 0 ? COMMENTS.waitsAfterFailure : COMMENTS.waits}.
        </span>
      )}
    </p>
  )
}
