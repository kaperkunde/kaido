import { Pill, type Tone } from "@/components/shared/pill"
import { forgeCopy } from "@/lib/strings/forge"

type Sync = keyof typeof forgeCopy.sync

const TONES: Record<Sync, Tone> = {
  none: "neutral",
  webhook: "success",
  polling: "neutral",
  error: "danger",
}

/** A repository's sync state, with the reason under it when there is one. */
export function SyncPill({
  sync,
  error,
}: {
  sync: Sync
  error: string | null
}) {
  return (
    <span className="flex min-w-0 flex-col items-end gap-1">
      <Pill tone={TONES[sync]}>{forgeCopy.sync[sync]}</Pill>
      {error && <span className="text-muted-foreground text-xs">{error}</span>}
    </span>
  )
}
