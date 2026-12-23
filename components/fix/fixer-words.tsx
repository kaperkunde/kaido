import type { FixStep } from "@/lib/generated/prisma/enums"
import { ABANDON, COMMENTS, REPRODUCE } from "@/lib/strings/fix"

/** A session's own words. Untrusted: plain text only. */
export function FixerNote({
  note,
  step,
}: {
  note: string | null
  /** Which session wrote it. */
  step: FixStep | null
}) {
  if (!note) return null
  return (
    <div>
      <p className="text-muted-foreground text-sm">
        {step === "reproduce" ? REPRODUCE.said : ABANDON.said}
      </p>
      <p className="break-words whitespace-pre-wrap">{note}</p>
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
