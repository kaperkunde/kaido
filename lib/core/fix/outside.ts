import { MAX_WAIT_MS } from "@/lib/core/fix/waits"
import { WAIT_MARK } from "@/lib/core/fix/waits"
import { setupFailure, storedRun } from "@/lib/core/main/checks"
import type { ForgeAdapter } from "@/lib/core/contracts/forge"
import { ownChecks, type Batching } from "@/lib/core/batches/line"
import type { Db } from "@/lib/db"
import type { FixRun } from "@/lib/generated/prisma/client"
import { OUTSIDE, RESUME } from "@/lib/strings/fix"

import { plain } from "./abandon"
import { oneLine } from "./claude-sessions"
import { failureKey, readFailures, type FailedCheck } from "./failures"
import { isUnderWay } from "./restart"
import { PUSHED, returnsOf } from "./returns"
import { timelineOf } from "./store"

/**
 * A fix whose checks fail for a reason outside the code that passes by itself:
 * no free machine, a network fault, a service that was down. The session runs
 * the failed jobs again and says that it waits. Only that first line has an
 * effect. Kaido watches the checks: on the run's own pull request, or else on
 * the main branch its issue is about. The App may not start a job, so each new
 * try is the session's.
 */

export const OUTSIDE_MARK = `${WAIT_MARK} checks`
const FIRST_LINE = /^KAIDO-WAIT: checks[ \t]*$/
const NOTE_MAX = 200

const MINUTE = 60_000
/** Between two tries that fail for the same reason. The last one repeats. */
const GAPS_MS = [10 * MINUTE, 60 * MINUTE, 6 * 60 * MINUTE]
/** Then a person is asked. */
const MAX_OUTSIDE_MS = MAX_WAIT_MS
/** How often jobs whose machine could not be set up run again, unasked. */
export const SETUP_TRIES_MAX = 3
/** Between two looks at a pull request's checks. */
export const LOOK_EVERY_MS = 3 * MINUTE

const gapAfter = (tries: number) =>
  GAPS_MS[Math.min(Math.max(tries, 1), GAPS_MS.length) - 1]!

/** A fix run and a pull request run keep the same. */
type Waiting = Pick<
  FixRun,
  "outsideSince" | "outsideAt" | "outsideTries" | "failureKey"
>

/** For the team: what it waits for, in the session's own words. */
export const outsideView = (
  run: Pick<
    FixRun,
    "outsideNote" | "outsideSince" | "outsideTries" | "updatedAt"
  >,
) => ({
  note: run.outsideNote ?? OUTSIDE.noReason,
  since: (run.outsideSince ?? run.updatedAt).toISOString(),
  tries: run.outsideTries,
})

/** What to store when a session says that it waits. `known`: the failure. */
export const startWait = (
  run: Waiting,
  note: string,
  known: string | null,
  now: Date,
) => ({
  outsideNote: note,
  outsideSince: run.outsideSince ?? now,
  outsideAt: now,
  outsideTries: run.outsideTries + 1,
  failureKey: known,
})

/**
 * What becomes of a wait whose checks did not pass. The same failure goes back
 * after a while, longer each time, and another one at once.
 */
export function afterLook(
  run: Waiting,
  seen: Exclude<Seen, { state: "passed" }>,
  now: Date,
): { step: "wait" | "still" | "other" | "ask"; failureKey: string | null } {
  const tried = run.outsideAt ?? now
  const known = run.failureKey
  if (
    (seen.state === "failed" && seen.over) ||
    now.getTime() - +(run.outsideSince ?? tried) >= MAX_OUTSIDE_MS
  ) {
    return { step: "ask", failureKey: known }
  }
  if (seen.state === "pending") return { step: "wait", failureKey: known }
  const key = failureKey(seen.checks)
  const other = seen.since && known !== null && key !== known
  // One that fails in another way each time is not sent on without end.
  const atOnce = other && run.outsideTries <= GAPS_MS.length
  const waited = now.getTime() - tried.getTime()
  return !atOnce && waited < gapAfter(run.outsideTries)
    ? { step: "wait", failureKey: known ?? key }
    : { step: other ? "other" : "still", failureKey: key }
}

/** What a session may do about a cause outside the code. */
export const outsideRules = (repo: string) =>
  [
    "- The cause of a failed check can be outside the code and pass by itself: no free machine to run it, a timeout or network fault at GitHub or a registry, a service that was down. Then change no code and ask nobody. Run the failed jobs again yourself, with the run id from the link of the failed run:",
    `  gh api -X POST repos/${repo}/actions/runs/<run id>/rerun-failed-jobs`,
    "  Only for the failed run this task is about: the same commit, and only jobs that check or test. Read the workflow first: this command runs all failed jobs again, and the jobs that come after them. Not if they run or wait for a machine already, not if the workflow has a newer run on that branch, and never when the failure comes from the code. Look right before you start them:  gh api repos/${repo}/actions/runs/<run id>  . Start no other workflow, release, publish or deploy, and push no tag.",
    "  If one of those jobs releases, publishes or deploys, a person of the team has to say yes to that first, for this one run. To approve the fix is not that yes. End with needs_person and ask just for it: say which workflow runs again and what it publishes, with the button “Run it again” (action comment). Never ask whether somebody has started it, and do not leave it to them: look yourself. After the yes, look again and start it yourself, once: another try needs another yes. Never approve what waits for an approval at GitHub, and change no protection.",
    "  Do not wait for the result. Make your last message exactly this, with nothing before it and no code block:",
    `  ${OUTSIDE_MARK}`,
    "  <one short, plain sentence for the team: what it waits for>",
    "  Kaido watches the checks and comes back if they fail again. This comes before needs_person, which is for what only a person can do: an expired key, a permission, a setting, or a re-run that GitHub refuses you. Say exactly what to do and where.",
  ].join("\n")

/** What the session's last message says it waits for, or null. */
export function readOutside(message: string | undefined): string | null {
  if (!message) return null
  const [first = "", ...rest] = message.trim().split(/\r\n?|\n|\u2028|\u2029/)
  if (!FIRST_LINE.test(first)) return null
  return oneLine(plain(rest), NOTE_MAX) || OUTSIDE.noReason
}

const mainCheck = (db: Db, run: FixRun) =>
  db.mainBranchCheck.findFirst({
    where: { issueId: run.issueId, repoId: run.repoId },
    include: { repo: { select: { mainBranchRead: true } } },
  })

/** Its name, where failed jobs can be run again like this. */
export async function onGithub(db: Db, repoId: string): Promise<string | null> {
  const repo = await db.repo.findUniqueOrThrow({
    where: { id: repoId },
    include: { connection: { select: { provider: true } } },
  })
  return repo.connection.provider === "github" ? repo.fullName : null
}

/**
 * The repository whose failed jobs the run's session may run again. Null: no
 * checks of it are watched, or not on GitHub.
 */
export async function rerunsIn(db: Db, run: FixRun): Promise<string | null> {
  if (run.step === "reproduce") return null
  return run.prNumber || (await mainCheck(db, run))
    ? onGithub(db, run.repoId)
    : null
}

export type Seen =
  | { state: "pending" }
  | { state: "passed" }
  /** `since`: it failed after the last try began, as far as that is known. */
  | {
      state: "failed"
      checks: FailedCheck[]
      since: boolean
      /** A person is asked now: no more tries, or somebody cancelled one. */
      over?: "setup" | "cancelled"
    }

type MainCheck = NonNullable<Awaited<ReturnType<typeof mainCheck>>>

const failedOn = (row: MainCheck): FailedCheck[] => [
  {
    name: row.name,
    url: storedRun(row.latest)?.url ?? null,
    step: row.step,
    error: row.output,
  },
]

/**
 * What a session that starts to wait knows: `failureKey()` of the last failure
 * on the main branch, also while it runs again. On a pull request it is the one
 * the session was last sent.
 */
export async function knownFailure(
  db: Db,
  run: FixRun,
): Promise<string | null> {
  if (run.prNumber) {
    const last = returnsOf(run).at(-1)
    const pushed = timelineOf(run).findLastIndex((e) => e.event === PUSHED)
    return last && !last.clash && last.index > pushed ? last.key : null
  }
  const row = await mainCheck(db, run)
  return row?.state === "failing" ? failureKey(failedOn(row)) : null
}

/** Where a person can look at what it waits for. */
export const outsideUrl = async (db: Db, run: FixRun) =>
  run.prUrl ?? storedRun((await mainCheck(db, run))?.latest)?.url ?? null

/** How the main branch check of the run's issue stands, from what is stored. */
export async function lookAtMain(db: Db, run: FixRun): Promise<Seen> {
  const row = await mainCheck(db, run)
  const latest = storedRun(row?.latest)
  if (!row || !latest) return { state: "pending" }
  if (row.state === "passing") return { state: "passed" }
  const { outsideAt } = run
  const readAt = row.repo.mainBranchRead?.readAt
  if (
    row.state !== "failing" ||
    row.running ||
    // Not read since: a run that was started again does not show yet.
    (outsideAt && (!readAt || readAt <= outsideAt))
  ) {
    return { state: "pending" }
  }
  const since = !outsideAt || new Date(latest.finishedAt) > outsideAt
  const setup = setupFailure(latest)
  const over =
    setup === "cancelled"
      ? setup
      : setup && since && run.outsideTries >= SETUP_TRIES_MAX
        ? "setup"
        : undefined
  return { state: "failed", checks: failedOn(row), since, over }
}

/** Whether the run's main branch failed while its machines were set up. */
export const failedSetup = async (db: Db, run: FixRun): Promise<boolean> => {
  const row = await mainCheck(db, run)
  return (
    row?.state === "failing" && setupFailure(storedRun(row.latest)) !== null
  )
}

/** How the checks stand on the commit of the run's own pull request. */
export async function lookAtPull(
  { forge, repo }: { forge: ForgeAdapter; repo: string },
  run: FixRun,
  required: string[],
  stored: Batching,
): Promise<Seen> {
  const head = await forge.getBranch(repo, run.branch!)
  const sha = head.ok ? head.branch?.sha : null
  const found = sha ? await forge.getChecks(repo, sha) : null
  if (!found?.ok) return { state: "pending" }
  const own = ownChecks(stored, found.runs)
  if (own.skipped.length > 0) return { state: "pending" }
  const has = (name: string) => own.runs.some((check) => check.name === name)
  const counted = own.runs.filter(
    ({ name }) => required.length === 0 || required.includes(name),
  )
  // One that failed before the others are done says nothing yet of them.
  if (
    counted.length === 0 ||
    !required.every(has) ||
    counted.some(isUnderWay)
  ) {
    return { state: "pending" }
  }
  // Its session runs a cancelled one again, as any other.
  const failing = counted.filter(
    (check) => check.state === "failed" || check.stopped,
  )
  return failing.length === 0
    ? { state: "passed" }
    : {
        state: "failed",
        checks: await readFailures(forge, repo, failing),
        since: true,
      }
}

/** Why the session goes on after such a wait, if it was not told yet. */
export function wokenFor(
  run: Pick<FixRun, "timeline">,
): "still" | "other" | "asked" | "setup" | "cancelled" | null {
  const { event } =
    timelineOf(run).findLast(({ event }) =>
      [
        OUTSIDE.still,
        OUTSIDE.other,
        OUTSIDE.tooLong,
        OUTSIDE.over.setup.event,
        OUTSIDE.over.cancelled.event,
        RESUME.resumed,
        "Session started",
      ].includes(event),
    ) ?? {}
  if (event === OUTSIDE.still) return "still"
  if (event === OUTSIDE.other) return "other"
  if (event === OUTSIDE.over.setup.event) return "setup"
  if (event === OUTSIDE.over.cancelled.event) return "cancelled"
  return event === OUTSIDE.tooLong ? "asked" : null
}
