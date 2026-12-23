import { pauseView, type PauseView } from "@/lib/core/fix/usage"
import { fixerConfigured } from "@/lib/core/fix/fixer"
import { getDb } from "@/lib/db"
import { requireAdmin } from "@/lib/server/session"
import { LIMIT } from "@/lib/strings/fix"

import { ClockTime, PauseButton } from "./pause-button"

/** Why no fix starts now, and the way to let them. Not a warning to clear. */
export function PauseNotice({ pause }: { pause: PauseView }) {
  const at = pause.resetsAt ?? pause.triesAt
  return (
    <section
      aria-label={LIMIT.label}
      className="border-border bg-card rounded-card flex flex-wrap items-center justify-between gap-3 border p-4"
    >
      <p className="min-w-0 flex-1 basis-60 break-words">
        {pause.reason === "person"
          ? LIMIT.byPerson(pause.by)
          : pause.percent !== null
            ? LIMIT.near(pause.percent)
            : LIMIT.reached}{" "}
        {pause.reason === "usage" &&
          (pause.trying || !at ? (
            LIMIT.trying
          ) : (
            <>
              {pause.resetsAt ? LIMIT.goesOn : LIMIT.triesAgain}{" "}
              <ClockTime at={at.toISOString()} />.
            </>
          ))}
      </p>
      {!pause.trying && (
        <PauseButton
          paused={false}
          label={pause.reason === "person" ? LIMIT.resume : LIMIT.tryNow}
          pending={pause.reason === "person" ? LIMIT.resuming : LIMIT.tryingNow}
        />
      )}
    </section>
  )
}

/**
 * The notice while the fixer is paused. With `issueId` only where that issue's
 * fix waits for it.
 */
export async function FixerPause({ issueId }: { issueId?: string }) {
  await requireAdmin()
  const db = getDb()
  const pause = await pauseView(db, new Date())
  if (!pause) return null
  if (
    issueId &&
    (await db.fixRun.count({
      where: { issueId, state: { in: ["queued", "starting"] } },
    })) === 0
  ) {
    return null
  }
  return <PauseNotice pause={pause} />
}

/** Pauses the queue by hand. Nothing while it is paused already. */
export async function PauseFixes() {
  await requireAdmin()
  if (!fixerConfigured() || (await pauseView(getDb(), new Date()))) return null
  return <PauseButton paused label={LIMIT.pause} pending={LIMIT.pausing} />
}
