import { ABANDON, COMMENTS } from "@/lib/strings/fix"

/** A session's own words. Untrusted: plain text only. */
export function FixerNote({ note }: { note: string | null }) {
  if (!note) return null
  return (
    <div>
      <p className="text-muted-foreground text-sm">{ABANDON.said}</p>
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
