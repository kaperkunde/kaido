import { advancePull, stoppedAt } from "@/lib/core/pulls/run"
import { isOver, PULL_BUSY } from "@/lib/core/pulls/store"
import { mergesInTurn } from "@/lib/core/pulls/turns"
import type { Db } from "@/lib/db"
import type { FixRun, PullRun } from "@/lib/generated/prisma/client"
import { FIXERS } from "@/lib/strings/fixers"

import { chooseFixer, type Choice, type Job } from "./choose"
import { fixerIdOf } from "./fixer"
import { endIssueWaits } from "./issue-wait"
import { holdsNoPlace } from "./free-machine"
import { advance } from "./machine"
import { LOOK_EVERY_MS } from "./outside"
import { HELD, heldPulls } from "./pause-held"
import { endPullWaits } from "./pull-wait"
import { busyRuns, freePlaces } from "./places"
import { wakeRepo } from "./queue"
import { BUSY_STATES, CI, isFinal, NOT_WAITING } from "./states"
import { endToolWaits } from "./tool-wait"
import { giveTurnBack, mayGoOn, pauseView } from "./usage"
import { endWaits } from "./wait"

/**
 * One job per repository. A pass works every run that holds one of its places
 * side by side, then fills the free places one by one (`Repo.parallelFixes`):
 * runs that are half done first, then fix runs, then pull request runs.
 * Several repositories run side by side too. A run that waits for another fix,
 * for an issue, for a pull request, for an answer about a tool, for something
 * outside the code, for a machine to run its checks or for its turn in a batch
 * holds no place, but only so many may wait for a machine (`places.ts`). While
 * the fixer is paused (`usage.ts`) none starts and none goes on. One that only
 * waits for its own session provider lets the others go first.
 */

const OLDEST = [{ createdAt: "asc" as const }]
const oldestFix = [...OLDEST, { number: "asc" as const }]
const oldestPull = [...OLDEST, { id: "asc" as const }]

/** `wake`: look again at once, or only when somebody waits for the place. */
type Done = { said: string; wake: "now" | "freed" | null }

/** Its next step starts a session, or sends one on. */
const needsSession = ({ fix, pull }: Job) =>
  ["queued", "starting"].includes((fix ?? pull).state)

/** How a job goes on now. `turn`: the provider whose one turn it took. */
type Go = { choice?: Choice; turn: string | null }

/** "this": it waits for usage. "all": so does every other. */
async function placeFor(
  db: Db,
  job: Job,
  now: Date,
): Promise<Go | "this" | "all"> {
  if (!needsSession(job)) return { turn: null }
  const run = job.fix ?? job.pull
  // A session that is there goes on where it is.
  if (job.fix ? job.fix.sessionId !== null : stoppedAt(job.pull) !== null) {
    const id = fixerIdOf(run)
    const may = await mayGoOn(db, id, now)
    if (may !== "no") return { turn: may === "turn" ? id : null }
    return (await pauseView(db, now)) ? "all" : "this"
  }
  const choice = await chooseFixer(db, job, now)
  if (choice.seat) {
    return { choice, turn: choice.seat.turn ? choice.seat.id : null }
  }
  if (!("wait" in choice)) return { choice, turn: null }
  if (choice.wait === "this") await sayWaits(db, job)
  return choice.wait
}

/** Others start meanwhile, so it says why it does not. */
async function sayWaits(db: Db, { fix, pull }: Job) {
  const data = { blockedOn: FIXERS.onlyWaiting }
  const where = (run: FixRun | PullRun) => ({ id: run.id, blockedOn: null })
  if (fix) await db.fixRun.updateMany({ where: where(fix), data })
  else await db.pullRun.updateMany({ where: where(pull), data })
}

export async function fixPass(
  db: Db,
  repoId: string,
  now: Date,
): Promise<string> {
  await endWaits(db, repoId, now)
  await endIssueWaits(db, repoId, now)
  await endPullWaits(db, repoId, now)
  await endToolWaits(db, repoId, now)
  await watchOutside(db, repoId, now)
  const { fixes, pulls } = await busyRuns(db, repoId)
  const busy: Job[] = [
    ...fixes.map((fix) => ({ fix })),
    ...pulls.map((pull) => ({ pull })),
  ]
  const free = await freePlaces(db, repoId)
  const done: Done[] = []
  const errors: unknown[] = []
  // One run that fails stops no other.
  const work = async (job: Job, go: Go) => {
    try {
      done.push(
        job.fix
          ? await fixStep(db, job.fix, now, go)
          : await pullStep(db, job.pull, now, go),
      )
    } catch (error) {
      errors.push(error)
    }
  }

  let paused = false
  const under: Promise<void>[] = []
  for (const job of busy) {
    const go = await placeFor(db, job, now)
    if (typeof go === "string") paused ||= go === "all"
    else under.push(work(job, go))
  }
  await Promise.all(under)

  const tried: string[] = []
  let worked = 0
  let waits = paused
  while (!paused && worked < free) {
    const job = await nextJob(db, repoId, tried, now)
    if (!job) break
    const go = await placeFor(db, job, now)
    if (typeof go === "string") paused = go === "all"
    else {
      // One that only its own providers refuse takes no place from the next.
      const { choice } = go
      if (!choice || choice.seat || !("every" in choice) || choice.every) {
        worked += 1
      }
      await work(job, go)
    }
    waits ||= typeof go === "string"
    tried.push((job.fix ?? job.pull).id)
  }
  if (waits) done.push(await greenMerges(db, repoId, now))

  if (errors.length > 0) {
    if (done.length === 0) throw errors[0]
    for (const error of errors) {
      console.error(
        "[fix] run failed",
        error instanceof Error ? error.name : "error",
      )
    }
  }
  // Anything that waits is looked at again by the next tick.
  if (
    done.some(({ wake }) => wake === "now") ||
    (done.some(({ wake }) => wake === "freed") && (await waiting(db, repoId)))
  ) {
    await wakeRepo(db, repoId, "next step")
  }
  return done.map(({ said }) => said).join(", ") || "idle"
}

/** Runs that wait for something outside the code hold no place either. */
async function watchOutside(db: Db, repoId: string, now: Date) {
  const runs = await db.fixRun.findMany({
    where: {
      repoId,
      OR: [
        { state: "waiting_outside" },
        {
          state: "waiting_ci",
          ciState: { in: [CI.queued, CI.batch, CI.permission] },
          ...NOT_WAITING,
          updatedAt: { lte: new Date(now.getTime() - LOOK_EVERY_MS) },
        },
      ],
    },
    orderBy: oldestFix,
  })
  for (const run of runs) {
    try {
      await advance(db, run, now)
    } catch (error) {
      console.error(
        "[fix] checks not read",
        error instanceof Error ? error.name : "error",
      )
    }
  }
}

/** Who gets the next free place. `tried` had their go in this pass. */
async function nextJob(
  db: Db,
  repoId: string,
  tried: string[],
  now: Date,
): Promise<Job | null> {
  const fixes = await db.fixRun.findMany({
    where: { repoId, state: { in: BUSY_STATES }, ...NOT_WAITING },
    select: { issueId: true, prNumber: true },
  })
  const pulls = await db.pullRun.findMany({
    where: { repoId, state: { in: PULL_BUSY } },
    select: { prNumber: true },
  })
  const numbers = (rows: { prNumber: number | null }[]) =>
    rows.flatMap((row) => row.prNumber ?? [])
  const held = await heldPulls(db, repoId)
  const later = await mergesInTurn(db, repoId, held, now)
  const fix = {
    repoId,
    state: "queued" as const,
    ...NOT_WAITING,
    NOT: { issue: HELD },
    // One that has not begun waits until fixing is on.
    AND: {
      OR: [
        { attempts: { gt: 0 } },
        { sessionId: { not: null } },
        { repo: { fixingEnabled: true } },
      ],
    },
    id: { notIn: tried },
    // A fix starts from the test that a run for its issue still writes.
    issueId: { notIn: fixes.map((row) => row.issueId) },
    // Never two sessions on one pull request.
    OR: [{ prNumber: null }, { prNumber: { notIn: numbers(pulls) } }],
  }
  const pull = {
    repoId,
    state: "queued" as const,
    id: { notIn: tried },
    prNumber: { notIn: [...numbers(fixes), ...held, ...later] },
  }
  const fixRun = (where: object) =>
    db.fixRun.findFirst({ where: { ...fix, ...where }, orderBy: oldestFix })
  const pullRun = (where: object) =>
    db.pullRun.findFirst({ where: { ...pull, ...where }, orderBy: oldestPull })

  // One that stopped on the usage limit is half done: it goes first. Then one
  // whose wait for another fix is over.
  const limited = { limitedAt: { not: null } }
  const first = await fixRun(limited)
  if (first) return { fix: first }
  const limitedPull = await pullRun(limited)
  if (limitedPull) return { pull: limitedPull }
  // Fix runs go first: many red pull requests must not hold them up.
  const next =
    (await fixRun({ waitingSince: { not: null } })) ?? (await fixRun({}))
  if (next) return { fix: next }
  const last = await pullRun({})
  return last && { pull: last }
}

async function fixStep(
  db: Db,
  run: FixRun,
  now: Date,
  { choice, turn }: Go,
): Promise<Done> {
  await advance(db, run, now, choice)
  const after = await db.fixRun.findUnique({ where: { id: run.id } })
  if (turn && after?.state !== "session_running") {
    await giveTurnBack(db, turn, now)
  }
  if (!after) return { said: "gone", wake: null }
  const goOn =
    after.state !== run.state &&
    (after.state === "starting" || after.state === "branch_pushed")
  const freed =
    isFinal(after.state) ||
    after.state === "pr_open" ||
    after.state === "paused" ||
    after.state === "waiting_outside" ||
    holdsNoPlace(after) ||
    after.waitingForId !== null ||
    after.waitingForIssueId !== null ||
    after.waitingForPull !== null ||
    after.waitingForTools ||
    // Its wait was over at once, or it starts anew: it is next in line.
    (after.state === "queued" && run.state !== "queued" && !after.limitedAt)
  return {
    said: `run ${run.number}: ${after.state}`,
    wake: goOn ? "now" : freed ? "freed" : null,
  }
}

/** A step of a pull request run. */
async function pullStep(
  db: Db,
  run: PullRun,
  now: Date,
  { choice, turn }: Go,
): Promise<Done> {
  await advancePull(db, run, now, { choice })
  const after = await db.pullRun.findUnique({ where: { id: run.id } })
  if (turn && after?.state !== "running") await giveTurnBack(db, turn, now)
  if (!after) return { said: "gone", wake: null }
  return {
    said: `pull request ${after.prNumber}: ${after.state}`,
    wake: isOver(after.state) ? "freed" : null,
  }
}

/** A pull request that is green by now needs no session to be merged. */
async function greenMerges(db: Db, repoId: string, now: Date): Promise<Done> {
  const runs = await db.pullRun.findMany({
    where: { repoId, state: "queued", merge: true },
    orderBy: OLDEST,
    take: 5,
  })
  for (const run of runs) await advancePull(db, run, now, { session: false })
  return { said: "paused", wake: null }
}

async function waiting(db: Db, repoId: string): Promise<boolean> {
  const where = { repoId, state: "queued" as const }
  return (
    (await db.fixRun.findFirst({ where: { ...where, ...NOT_WAITING } })) !==
      null || (await db.pullRun.findFirst({ where })) !== null
  )
}
