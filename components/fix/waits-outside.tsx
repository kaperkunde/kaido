import { Card, CardContent } from "@kaperkunde/ui/card"

import { MACHINE, OUTSIDE, WAIT } from "@/lib/strings/fix"

const clock = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
  timeZoneName: "short",
})

/** A run that waits for something outside the code. `children`: a way out. */
export function WaitsOutside({
  wait,
  children,
}: {
  wait: { note: string; since: string }
  children?: React.ReactNode
}) {
  return (
    <Card>
      <CardContent className="flex flex-col gap-2">
        {/* The session's own words: plain text only. */}
        <h2 className="break-words">{OUTSIDE.line(wait.note)}</h2>
        <p className="text-muted-foreground text-sm">
          {WAIT.since} {clock.format(new Date(wait.since))}. {OUTSIDE.itself}
        </p>
        {children}
      </CardContent>
    </Card>
  )
}

/** Its checks are queued for a machine. */
export function WaitsForMachine({ wait }: { wait: { since: string } }) {
  return (
    <Card>
      <CardContent className="flex flex-col gap-2">
        <h2>{MACHINE.title}</h2>
        <p className="text-muted-foreground text-sm">
          {WAIT.since} {clock.format(new Date(wait.since))}. {MACHINE.itself}
        </p>
      </CardContent>
    </Card>
  )
}
