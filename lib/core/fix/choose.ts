import { fail, ok, type Result } from "@kaperkunde/next-kit"
import { z } from "zod"

import type { FixerStatus, FixerUsage } from "@/lib/core/contracts/fixer"
import { fromPrivateRepo } from "@/lib/core/issues/private-words"
import { usedBy } from "@/lib/core/repos/links"
import {
  isAttached,
  lookUp,
  readsForPull,
  readsOf,
  sameRepo,
  type SessionReads,
} from "@/lib/core/repos/reads"
import type { Db } from "@/lib/db"
import type {
  FixerConnection,
  FixRun,
  PullRun,
  TriageSession,
} from "@/lib/generated/prisma/client"
import { FIXERS } from "@/lib/strings/fixers"

import { triageIsPrivate } from "@/lib/core/review/sessions"

import { confidentialPull } from "./confidential"
import { ANYWHERE, placesOf, pullPlaces, type Places } from "./elsewhere"
import { fixerName, fixerOfRow, fixerRows, INSTALL } from "./fixer"
import { givenUpOn } from "./ran-on"
import { readsForFix } from "./paired"
import { fixerChoice, pausedByPerson, roomAt, stopAt, takeRoom } from "./usage"

/**
 * Which session provider a new session starts on. Automatic: a plan with room
 * before a budget, and one that shows no limit last; among the same kind, the
 * one with the most left. In order: the first one below its maximum. Either
 * way one that did not start this session comes after the others, and what is
 * private goes only to a provider that may have it. One whose sessions of this
 * run keep ending with nothing gets no more of them (`elsewhere.ts`). A session
 * that is there already stays where it is.
 */

export type Seat = {
  id: string
  name: string
  /** For the run's screen. */
  why: string
  /** It took the one turn there was (`takeRoom`). */
  turn: boolean
  /** Another one can take it, and has not failed at it yet. */
  others: boolean
  /** Another one that has not failed at it is only out of usage. */
  full: boolean
}

export type Choice =
  | { seat: Seat }
  /**
   * There is no usage left: "all" for no session, "this" only for one that may
   * not go to the providers that have some.
   */
  | { seat: null; wait: "all" | "this" }
  /** No provider takes it. `every`: nor any other session. */
  | {
      seat: null
      reason: string
      every: boolean
      /** All it could have gone to had their tries: `elsewhere.ts`, `ran-on.ts`. */
      spent?: true
    }

/** What a session needs of its provider. */
export type Need = {
  private: boolean
  /** How many repositories it has to start with, beside its own. */
  reads: number
  failed: string[]
}

/** What waits in a repository's queue. */
export type Job =
  | { fix: FixRun; pull?: undefined; triage?: undefined }
  | { pull: PullRun; fix?: undefined; triage?: undefined }
  | { triage: TriageSession; fix?: undefined; pull?: undefined }

export const runOf = (job: Job) => job.fix ?? job.pull ?? job.triage

/** Private unless it is known not to be. What the forge does not say is. */
async function isPrivate(
  db: Db,
  { fix, pull }: Exclude<Job, { triage: TriageSession }>,
  repo: { orgId: string; fullName: string },
  extra: Result<SessionReads>,
): Promise<boolean> {
  if (!extra.ok || extra.reads.some((read) => read.private !== false)) {
    return true
  }
  const found = await lookUp(db, repo.orgId, [repo.fullName])
  if (!found.ok) return true
  if (found.seen.get(repo.fullName.toLowerCase())?.private !== false) {
    return true
  }
  const run = fix ?? pull
  const of = fix
    ? { id: fix.issueId }
    : { fixRuns: { some: { repoId: run.repoId, prNumber: pull.prNumber } } }
  const issues = await db.issue.findMany({
    where: of,
    select: { id: true, confidential: true },
  })
  if (issues.some((issue) => issue.confidential)) return true
  for (const { id } of issues) {
    if (await fromPrivateRepo(db, id, run.repoId)) return true
  }
  return pull ? confidentialPull(db, pull) : false
}

/**
 * How many of its app's other repositories a fix may start with: private ones,
 * and those it may get to change.
 */
async function ofItsApp(db: Db, run: FixRun): Promise<number> {
  const { appId } = await db.issue.findUniqueOrThrow({
    where: { id: run.issueId },
    select: { appId: true },
  })
  const rows = await db.repo.findMany({
    where: {
      ...usedBy(appId),
      id: { not: run.repoId },
      connection: { provider: "github" },
      OR: [{ private: true }, { private: null }, { fixingEnabled: true }],
    },
    select: { fullName: true },
  })
  // Those that were chosen as well are counted there.
  const chosen = readsOf(run.reads).filter((read) => !read.always)
  return rows.filter(
    ({ fullName }) => !chosen.some((read) => sameRepo(read.repo, fullName)),
  ).length
}

async function needOf(
  db: Db,
  job: Job,
  rows: FixerConnection[],
): Promise<Need> {
  const run = runOf(job)
  const failed = run.failedFixers
  if (job.triage) {
    // It starts with no other repository.
    const asks = rows.some((row) => !row.privateRepos)
    const hidden = asks && (await triageIsPrivate(db, job.triage))
    return { private: hidden, reads: 0, failed }
  }
  // With no choice, or no rule to keep, nobody is asked.
  if (rows.every((row) => row.privateRepos)) {
    const chosen = job.fix
      ? readsOf(job.fix.reads).filter(
          (read) => !read.always && isAttached(read),
        ).length
      : 0
    const reads =
      chosen +
      (job.fix ? await ofItsApp(db, job.fix) : 0) +
      (await db.appReadRepo.count({
        // Not known counts as private.
        where: {
          orgId: run.orgId,
          OR: [{ private: true }, { private: null }],
        },
      }))
    return { private: false, reads, failed }
  }
  const repo = await db.repo.findUniqueOrThrow({ where: { id: run.repoId } })
  const extra = job.fix
    ? await readsForFix(db, job.fix, repo)
    : await readsForPull(db, job.pull, repo)
  return {
    private: await isPrivate(db, job, repo, extra),
    reads: extra.ok ? extra.reads.filter(isAttached).length : 0,
    failed,
  }
}

/** How much is left of the fullest limit every session shares, in percent. */
function leftOf(usage: FixerUsage | null, now: Date): number | null {
  const shared = (usage?.windows ?? []).filter((window) => window.shared)
  if (shared.length === 0) return null
  const used = shared.map(({ usedPercent, resetsAt }) =>
    resetsAt && resetsAt <= now ? 0 : usedPercent,
  )
  return Math.max(0, Math.floor(100 - Math.max(...used)))
}

type Able = {
  row: FixerConnection
  status: FixerStatus | null
  knowsUsage: boolean
  left: number | null
  /** 0: a plan with room. 1: a budget. 2: it shows no room of its own. */
  kind: 0 | 1 | 2
  /** Its plan is used up, and it goes on for extra money. */
  paid: boolean
  failed: boolean
}

type Ranked = {
  every: FixerConnection[]
  /** Those in use, and which of them may have this one. */
  rows: FixerConnection[]
  allowed: FixerConnection[]
  need: Need
  inOrder: boolean
  /** Those that can take it now, the first choice first. */
  ranked: Able[]
  /** Those of the others that are only out of usage. */
  full: string[]
  /** Why the last of the others cannot. */
  reason: string | null
}

/** Looks at every provider that may have it, and takes nothing. */
async function rank(
  db: Db,
  job: Job,
  { spent, named, last }: Places,
  now: Date,
): Promise<Ranked> {
  const every = await fixerRows(db)
  const rows = every.filter((row) => row.enabled)
  const need = await needOf(db, job, rows)
  const allowed = rows.filter(
    (row) => (row.privateRepos || !need.private) && !spent.includes(row.id),
  )

  const choice = await fixerChoice(db)
  const inOrder = choice === "order"
  const full: string[] = []
  let reason: string | null = null
  const looked = await Promise.all(
    allowed.map(async (row): Promise<Able | null> => {
      const room = await roomAt(db, row, now)
      if (!room) {
        full.push(row.id)
        return null
      }
      const usage = room.usage.ok ? room.usage : null
      const left = leftOf(usage, now)
      if (!row.uncapped && left === null) {
        reason ??= FIXERS.noLimit
        return null
      }
      // The one there is gets asked by whoever starts it.
      const status = rows.length > 1 ? await fixerOfRow(row).status() : null
      if (status && (!status.ok || !status.signedIn)) {
        reason = status.ok ? FIXERS.signedOut : status.message
        return null
      }
      const paid = left !== null && left <= 100 - stopAt(row, choice)
      return {
        row,
        status: status?.ok ? status : null,
        knowsUsage: usage !== null,
        left,
        kind: left === null || paid ? 2 : usage?.budget ? 1 : 0,
        paid,
        failed: need.failed.includes(row.id),
      }
    }),
  )
  const short = ({ status }: Able) =>
    status?.readRepos !== undefined && status.readRepos < need.reads
  // `rows` are in the order an admin gave them, and sorting keeps it.
  const ranked = looked
    .filter((able) => able !== null)
    .toSorted(
      (a, b) =>
        Number(a.failed) - Number(b.failed) ||
        Number(b.row.id === named) - Number(a.row.id === named) ||
        last.indexOf(a.row.id) - last.indexOf(b.row.id) ||
        (inOrder
          ? Number(a.paid) - Number(b.paid)
          : Number(short(a)) - Number(short(b)) ||
            a.kind - b.kind ||
            (b.left ?? 0) - (a.left ?? 0)),
    )
  return { every, rows, allowed, need, inOrder, ranked, full, reason }
}

/** Whether a provider other than `not` could take the run's next session now. */
export async function takenElsewhere(
  db: Db,
  job: Job,
  not: { id: string; spent: string[] },
  now: Date,
): Promise<boolean> {
  const { ranked } = await rank(db, job, { ...ANYWHERE, spent: not.spent }, now)
  return ranked.some(({ row }) => row.id !== not.id)
}

/**
 * Whether the provider that a person named can take the run: now, or once it
 * has usage again.
 */
export async function mayTake(
  db: Db,
  run: FixRun,
  id: string,
  now: Date,
): Promise<Result<{ provider: string }>> {
  const row = (await fixerRows(db)).find((one) => one.id === id)
  if (!row) return fail("NOT_FOUND", FIXERS.notThere, { field: "provider" })
  const no = (why: (name: string) => string) =>
    fail("CONFLICT", why(fixerName(row)), { field: "provider" })
  if (!row.enabled) return no(FIXERS.isOff)
  const { allowed, ranked, full } = await rank(db, { fix: run }, ANYWHERE, now)
  if (!allowed.some((one) => one.id === id)) return no(FIXERS.notPrivate)
  const able = full.includes(id) || ranked.some((one) => one.row.id === id)
  return able ? ok({ provider: id }) : no(FIXERS.notNow)
}

export async function chooseFixer(
  db: Db,
  job: Job,
  now: Date,
): Promise<Choice> {
  if (await pausedByPerson(db)) return { seat: null, wait: "all" }
  const places = job.fix
    ? placesOf(job.fix)
    : job.pull
      ? pullPlaces(job.pull)
      : ANYWHERE
  const spent = [...places.spent, ...givenUpOn(runOf(job))]
  const found = await rank(db, job, { ...places, spent }, now)
  const { every, rows, allowed, need, inOrder, ranked, full, reason } = found
  if (every.length === 0)
    return { seat: null, reason: FIXERS.notConfigured, every: true }
  if (rows.length === 0)
    return { seat: null, reason: FIXERS.allOff, every: true }
  if (allowed.length === 0) {
    return {
      seat: null,
      reason: FIXERS.noPrivate,
      every: false,
      ...(spent.length > 0 ? { spent: true } : {}),
    }
  }

  // A person chose it for this try, so no other one takes it meanwhile.
  const waitsForNamed = () =>
    places.holdsOut &&
    places.named !== null &&
    !need.failed.includes(places.named) &&
    full.includes(places.named)
  for (const able of ranked) {
    if (waitsForNamed()) return { seat: null, wait: "this" }
    const { row, status, knowsUsage } = able
    const taken = await takeRoom(db, row, knowsUsage, now)
    if (taken === "no") {
      full.push(row.id)
      continue
    }
    const nameOf = (one: FixerConnection) =>
      (one === row && status?.name) || fixerName(one)
    const others = (ids: string[]) =>
      every.filter((one) => one !== row && ids.includes(one.id)).map(nameOf)
    const failed = others(need.failed)
    const empty = others([...places.spent, ...places.last])
    return {
      seat: {
        id: row.id,
        name: nameOf(row),
        why: [
          ...(failed.length > 0 ? [FIXERS.why.failed(failed)] : []),
          ...(empty.length > 0 ? [FIXERS.why.empty(empty)] : []),
          row.id === places.named
            ? FIXERS.why.named
            : whyOf(able, rows, inOrder),
          ...(need.private && rows.some((one) => !one.privateRepos)
            ? [FIXERS.why.private]
            : []),
        ].join(" "),
        turn: taken === "turn",
        others: ranked.some((one) => one !== able && !one.failed),
        full: full.some((id) => !need.failed.includes(id)),
      },
    }
  }
  if (full.length > 0) {
    return {
      seat: null,
      wait: allowed.length === rows.length ? "all" : "this",
    }
  }
  return {
    seat: null,
    reason: reason ?? FIXERS.notConfigured,
    every: allowed.length === rows.length,
  }
}

function whyOf(
  { row, left, kind }: Able,
  rows: FixerConnection[],
  inOrder: boolean,
): string {
  if (rows.length === 1) return FIXERS.why.only
  if (inOrder) return rows[0] === row ? FIXERS.why.order : FIXERS.why.next
  if (kind === 0) return FIXERS.why.left(left!)
  return kind === 1 ? FIXERS.why.budget(left!) : FIXERS.why.rest
}

/** The environment a repository's sessions get at a provider. */
export function environmentAt(
  repo: { fixerEnvironmentId: string | null; fixerEnvironments: unknown },
  id: string,
): string | null {
  if (id === INSTALL) return repo.fixerEnvironmentId
  return environmentsOf(repo.fixerEnvironments)[id] ?? null
}

export function environmentsOf(value: unknown): Record<string, string> {
  const parsed = z.record(z.string(), z.string()).safeParse(value)
  return parsed.success ? parsed.data : {}
}
