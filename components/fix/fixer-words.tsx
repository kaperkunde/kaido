import type { FixStep } from "@/lib/generated/prisma/enums"
import { ABANDON, COMMENTS, REPRODUCE } from "@/lib/strings/fix"

import { Markdown } from "./markdown"

/** Longer than this opens in place. */
const LONG = 600
const LONG_LINES = 10

/** A session's own words. Untrusted: only through `Markdown`. */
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
  return (
    <div>
      {!folded && (
        <p className="text-muted-foreground text-sm">
          {question
            ? ABANDON.asks
            : step === "reproduce"
              ? REPRODUCE.said
              : ABANDON.said}
        </p>
      )}
      {long || folded ? (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center underline md:min-h-8">
            {ABANDON.whole}
          </summary>
          <Markdown text={note} />
        </details>
      ) : (
        <Markdown text={note} />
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
