import { RelativeTime } from "@/components/shared/relative-time"
import { MODEL } from "@/lib/strings/model"

/** One line while the model cannot be asked. It goes once a call works. */
export function ModelStopped({
  stopped,
}: {
  stopped: { message: string; since: string } | null
}) {
  return (
    stopped && (
      <p role="status" className="text-warning w-full text-sm">
        <strong>{MODEL.stopped}</strong> {stopped.message} {MODEL.since}{" "}
        <RelativeTime date={stopped.since} />.
      </p>
    )
  )
}
