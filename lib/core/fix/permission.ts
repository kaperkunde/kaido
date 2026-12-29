import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { FixerPermission } from "@/lib/core/contracts/fixer"
import { movePull } from "@/lib/core/pulls/store"
import type { Db } from "@/lib/db"
import { PERMISSION, RESUME } from "@/lib/strings/fix"

import { oneLine } from "./claude-sessions"
import { fixerOf, type OnFixer } from "./fixer"
import { wakeRepo } from "./queue"
import { scrub } from "./scrub"
import { move, timelineOf, type TimelineFacts } from "./store"

/**
 * A session that stops because Claude wants a person to allow something. Kaido
 * never allows it: it declines, and the session goes on without. When that does
 * not help, the run waits for a person, who can allow it in the session itself.
 */

/** Declined by itself for one kind of request. The next one is a person's. */
export const DECLINES_MAX = 2
/** A request that still stands this long after it was declined is a person's. */
const STICKS_MS = 5 * 60_000
/** Without an id: this soon after, it is taken to be the one just declined. */
const SAME_MS = 30_000

/** The session's own words, as they are stored and shown. */
export type PermissionAsk = { wants: string | null; why: string | null }

type Run = {
  sessionId: string | null
  state: string
  blockedOn: string | null
  timeline: unknown
}
const entriesOf = (run: Run) =>
  timelineOf(run as Parameters<typeof timelineOf>[0])

/** The `where` for runs that wait for a person because of a permission. */
export const ASKS_PERMISSION = {
  state: "blocked",
  blockedOn: PERMISSION.waits,
} as const

/** What a run waits for a person with, or null. */
export function askedPermission(run: Run): PermissionAsk | null {
  if (run.state !== "blocked" || run.blockedOn !== PERMISSION.waits) return null
  return (
    entriesOf(run).findLast((entry) => entry.permission)?.permission ?? null
  )
}

/** From here on it counts anew: a new session, or a person dealt with it. */
const ANEW: string[] = ["Session started", RESUME.resumed, PERMISSION.goesOn]

const clean = (text: string | undefined, max: number) =>
  (text && oneLine(scrub(oneLine(text, 4000)), max)) || null

/** What to store of a run. `person`: it waits for one. False: it moved. */
type Write = (
  change: { person: boolean },
  entry?: { event: string; detail?: string; facts: TimelineFacts },
) => Promise<boolean>

export async function onPermission(
  db: Db,
  run: Run & OnFixer,
  request: FixerPermission,
  now: Date,
  write: Write,
): Promise<void> {
  const entries = entriesOf(run)
  const declined = entries
    .slice(entries.findLastIndex(({ event }) => ANEW.includes(event)) + 1)
    .flatMap(({ at, declined }) => (declined ? [{ at, ...declined }] : []))
  const id = request.id ?? null
  const kind = clean(request.tool, 100) ?? ""
  const wants = clean(request.wants ?? request.tool, 300)

  const last = declined.at(-1)
  const age = last?.id === id ? now.getTime() - Date.parse(last.at) : Infinity
  /** Declined already, and that has yet to show or did not arrive. */
  const again = age < (id ? STICKS_MS : SAME_MS)
  const stuck = id !== null && !again && age !== Infinity
  const often =
    declined.filter((one) => one.kind === kind).length >= DECLINES_MAX

  if (stuck || (often && !again)) {
    const why = stuck ? PERMISSION.stuck : clean(request.why, 300)
    const shown = askedPermission(run)
    const same = shown?.wants === wants && shown.why === why
    await write(
      { person: true },
      same
        ? undefined
        : {
            event: PERMISSION.asks,
            detail: wants ?? undefined,
            facts: { permission: { wants, why } },
          },
    )
    return
  }
  // Stored before the call: a crash during it still counts.
  const written = await write(
    { person: false },
    again
      ? undefined
      : {
          event: PERMISSION.declined,
          detail: wants ?? undefined,
          facts: { declined: { id, kind } },
        },
  )
  // Refused, it may have been answered already: the next pass sees.
  if (written) {
    await (
      await fixerOf(db, run)
    ).decline(run.sessionId!, PERMISSION.words, request.id)
  }
}

/**
 * A person says to go on without it. The next pass declines what the session
 * still asks then, so this never answers a request with anything but a no.
 */
export async function goOnWithout(
  db: Db,
  { orgId, runId, by }: { orgId: string; runId: string; by: string },
  now: Date,
): Promise<Result<{ runId: string }>> {
  const where = { id: runId, orgId }
  const fix = await db.fixRun.findFirst({ where })
  const pull = fix ? null : await db.pullRun.findFirst({ where })
  const run = fix ?? pull
  if (!run) return fail("NOT_FOUND", PERMISSION.noRun)
  if (!askedPermission(run)) return fail("CONFLICT", PERMISSION.notAsked)
  const change = { blockedOn: null, startedAt: now }
  const said = [now, PERMISSION.goesOn, `by ${by}`] as const
  const moved = fix
    ? await move(db, fix, { ...change, state: "session_running" }, ...said)
    : await movePull(db, pull!, { ...change, state: "running" }, ...said)
  if (!moved) return fail("CONFLICT", PERMISSION.notAsked)
  await wakeRepo(db, run.repoId, "went on without a permission")
  return ok({ runId })
}
