import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { READS_MAX } from "@/lib/core/contracts/reads"
import { neededToolsSchema } from "@/lib/core/contracts/verdict"
import { allPrivate } from "@/lib/core/repos/links"
import {
  checkReads,
  isAttached,
  mayBeShown,
  needsPerson,
  readOptions,
  readsOf,
  refreshRepos,
  sameRepo,
  type ReadRepo,
} from "@/lib/core/repos/reads"
import type { Db } from "@/lib/db"
import type {
  AccessRequest,
  FixRun,
  Prisma,
} from "@/lib/generated/prisma/client"
import type { AccessKind } from "@/lib/generated/prisma/enums"
import { ACCESS, ACCESS_WORDS, accessErrors } from "@/lib/strings/access"
import { READS } from "@/lib/strings/reads"

import { ACCESS_MAX, ACCESS_WHY_MAX } from "./access-limits"
import { heldRun } from "./access-open"
import { oneLine } from "./cut"
import { fixerIdOf, fixerRows } from "./fixer"
import { fromTrusted } from "./origin"
import { wakeRepo } from "./queue"
import { scrub } from "./scrub"
import { isFinal } from "./states"

/**
 * What a run asks for beside what it started with: repositories to read, and
 * tools where a PCP is connected (`lib/core/pcp/access.ts`; nothing here needs
 * one). What an admin's list for the app covers is given at once, and so is
 * what is public. The rest is one question to a person, and only their browser
 * says yes to it.
 */

export type Need = { name: string; why: string }
export type AccessAnswer = {
  name: string
  /** `each_time`, `unknown` and `refused` leave no row. */
  state: AccessRequest["state"] | "has" | "each_time" | "unknown" | "refused"
  next: string
}

type Tx = Prisma.TransactionClient
type By = { userId: string; name: string }

/** On the issue's timeline, and only the team reads that. */
export const noteAccess = (
  tx: Db | Tx,
  run: Pick<FixRun, "id" | "issueId">,
  body: string,
  now: Date,
  by?: By,
) =>
  tx.activityEntry.create({
    data: {
      issueId: run.issueId,
      fixRunId: run.id,
      type: "fix_run",
      body,
      createdAt: now,
      ...(by ? { authorId: by.userId, authorName: by.name } : {}),
    },
  })

export const whyOf = (why: string) => oneLine(scrub(why), ACCESS_WHY_MAX)

/**
 * Whether the provider of a run's session gets nothing private. An admin can
 * turn that off while it runs, so it is asked each time.
 */
async function isPublicOnly(
  db: Db,
  run: Pick<FixRun, "fixerId">,
): Promise<{ here: boolean; everywhere: boolean }> {
  const rows = await fixerRows(db)
  const at = rows.find((row) => row.id === fixerIdOf(run))
  return {
    here: at?.privateRepos !== true,
    everywhere: !rows.some((row) => row.enabled && row.privateRepos),
  }
}

/** Not known counts as private. */
const isHidden = (row: Pick<AccessRequest, "kind" | "private">) =>
  row.kind === "repository" && row.private !== false

/** `publicOnly`: its session gets nothing private where it is. */
export function answerOf(row: AccessRequest, publicOnly = false): AccessAnswer {
  const next =
    row.state !== "granted"
      ? ACCESS_WORDS[row.state]
      : row.kind === "tool"
        ? ACCESS_WORDS.use
        : row.inSession
          ? ACCESS_WORDS.read
          : publicOnly && isHidden(row)
            ? ACCESS_WORDS.elsewhere
            : ACCESS_WORDS.clone
  return { name: row.name, state: row.state, next }
}

/**
 * Keeps what is asked for, with the run held. An answer that is there stands,
 * unless nobody gave one in time. `fresh`: it is new.
 */
export async function keepAccess(
  tx: Tx,
  run: FixRun,
  {
    granted,
    ...asked
  }: {
    kind: AccessKind
    name: string
    why: string
    granted: boolean
    private?: boolean | null
    tier?: string
    inputSchema?: string | null
  },
  now: Date,
  /** What was allowed is not what this is any more. */
  renew: (before: AccessRequest) => boolean = () => false,
): Promise<Result<{ row: AccessRequest; fresh: boolean }>> {
  const of = { fixRunId: run.id, kind: asked.kind, name: asked.name }
  const before = await tx.accessRequest.findUnique({
    where: { fixRunId_kind_name: of },
  })
  if (before && before.state !== "cancelled" && !renew(before)) {
    return ok({ row: before, fresh: false })
  }
  const data = {
    ...asked,
    state: granted ? ("granted" as const) : ("waiting" as const),
    decidedAt: granted ? now : null,
    decidedBy: null,
    createdAt: now,
  }
  // A new id: an answer to what an old card showed is none to this.
  if (before) await tx.accessRequest.delete({ where: { id: before.id } })
  const all = await tx.accessRequest.count({ where: { fixRunId: run.id } })
  if (all >= ACCESS_MAX) return fail("RATE_LIMITED", accessErrors.tooMany)
  const row = await tx.accessRequest.create({
    data: { ...data, orgId: run.orgId, fixRunId: run.id },
  })
  return ok({ row, fresh: true })
}

/** What a verdict names. Nothing where it cannot be read. */
export function readNeededTools(tools: unknown): Need[] {
  const read = neededToolsSchema.safeParse(tools)
  return read.success
    ? read.data.map(({ tool, why }) => ({ name: tool, why: why ?? "" }))
    : []
}

/** What a run may read, with one more. */
const withRead = (run: Pick<FixRun, "reads">, given: ReadRepo): ReadRepo[] => {
  const reads = readsOf(run.reads)
  const had = reads.find((row) => sameRepo(row.repo, given.repo))
  const read: ReadRepo = { ...had, ...given, attach: true }
  // The organization's are read again at each start. This one stays.
  delete read.always
  return [...reads.filter((row) => row !== had), read]
}

/** Its session asks for repositories to read. */
export async function askForRepos(
  db: Db,
  run: FixRun,
  needs: Need[],
  now: Date,
): Promise<Result<{ answers: AccessAnswer[] }>> {
  const { repo, issue } = await db.fixRun.findUniqueOrThrow({
    where: { id: run.id },
    select: { repo: true, issue: { select: { appId: true } } },
  })
  const checked = await checkReads(
    db,
    run.orgId,
    repo,
    // The next session starts with it (`withRead`).
    needs.map(({ name, why }) => ({
      repo: name,
      why: whyOf(why),
      attach: true,
    })),
  )
  if (!checked.ok) return checked
  const options = (await readOptions(db, run.orgId))(issue.appId)
  const held = needsPerson(checked, options)
  // A stranger's words may have steered the session to it.
  const trusted = await fromTrusted(db, run.issueId)
  const publicOnly = await isPublicOnly(db, run)

  const answers: AccessAnswer[] = []
  for (const { name } of needs) {
    const read = checked.reads.find((row) => sameRepo(row.repo, name))
    if (!read) {
      answers.push(
        sameRepo(name, repo.fullName)
          ? { name, state: "has", next: ACCESS_WORDS.has }
          : { name, state: "unknown", next: ACCESS_WORDS.notSeen },
      )
      continue
    }
    const covered = !held.includes(read)
    // Not on the app's list, but anybody can read it.
    const open = !covered && read.private === false
    // One of the organization's, and what is made of it stays private too.
    const inside =
      !covered &&
      !open &&
      checked.fixedPrivate === true &&
      options.some((option) => sameRepo(option.fullName, read.repo))
    const asked = await db.$transaction((tx) =>
      askForRepo(
        tx,
        run.id,
        {
          ...read,
          ...(trusted && open ? { open } : {}),
          ...(trusted && inside ? { inside } : {}),
        },
        { allowed: trusted && (covered || open || inside), publicOnly },
        now,
      ),
    )
    if (!asked.ok) return asked
    answers.push(asked.answer)
  }
  return ok({ answers })
}

async function askForRepo(
  tx: Tx,
  runId: string,
  read: ReadRepo,
  {
    allowed,
    publicOnly,
  }: { allowed: boolean; publicOnly: { here: boolean; everywhere: boolean } },
  now: Date,
): Promise<Result<{ answer: AccessAnswer }>> {
  const run = await heldRun(tx, runId)
  if (isFinal(run.state)) return fail("CONFLICT", accessErrors.over)
  const name = read.repo
  const why = read.why ?? ""
  const of = { fixRunId: run.id, kind: "repository" as const }
  const before = await tx.accessRequest.findFirst({ where: { ...of, name } })
  const had = readsOf(run.reads)
  const mine = had.find((row) => sameRepo(row.repo, name))
  // One it was to clone itself: nobody has to allow it again, and if it cannot,
  // a new session starts with it.
  const toClone = mine && !isAttached(mine) && !run.prNumber
  const granted = allowed || Boolean(toClone)
  if (!toClone && (!before || before.state === "cancelled")) {
    if (mine) {
      return ok({ answer: { name, state: "has", next: ACCESS_WORDS.has } })
    }
    const no = (next: string) =>
      ok({ answer: { name, state: "refused" as const, next } })
    if (run.prNumber) return no(ACCESS_WORDS.pullOpen)
    // Nobody is asked for what no session could get.
    if (read.private !== false && publicOnly.everywhere) {
      return no(ACCESS_WORDS.publicOnly)
    }
    const waiting = await tx.accessRequest.count({
      where: { ...of, state: "waiting" },
    })
    // What every fix has comes after what this one asked for.
    const chosen = had.filter((row) => !row.always).length
    if (chosen + waiting >= READS_MAX) return no(ACCESS_WORDS.noRoom)
  }
  const kept = await keepAccess(
    tx,
    run,
    { kind: "repository", name, why, private: read.private, granted },
    now,
  )
  if (!kept.ok) return kept
  if (kept.fresh) {
    if (granted) {
      await tx.fixRun.update({
        where: { id: run.id },
        data: { reads: withRead(run, read) },
      })
    }
    const words =
      ACCESS.activity[
        !granted
          ? "asks"
          : read.open
            ? "open"
            : read.inside
              ? "inside"
              : "covered"
      ]
    await noteAccess(tx, run, words(run.number, name, why), now)
  }
  return ok({ answer: answerOf(kept.row, publicOnly.here) })
}

/** The repositories a run's session may know of, with what each holds. */
export async function reposFor(db: Db, run: FixRun) {
  await refreshRepos(db, run.orgId)
  const { repo, issue } = await db.fixRun.findUniqueOrThrow({
    where: { id: run.id },
    select: { repo: true, issue: { select: { appId: true } } },
  })
  const trusted = await fromTrusted(db, run.issueId)
  return (await readOptions(db, run.orgId))(issue.appId)
    .filter(
      (option) =>
        mayBeShown(option, trusted) &&
        !sameRepo(option.fullName, repo.fullName),
    )
    .map(({ fullName, private: hidden, holds, apps }) => ({
      name: fullName,
      // Not known counts as private.
      private: hidden !== false,
      holds: scrub(holds),
      ...(trusted ? { apps } : {}),
    }))
}

/** All that a run asked for, as its session hears of it. */
export async function accessOf(db: Db, runId: string) {
  const run = await db.fixRun.findUniqueOrThrow({
    where: { id: runId },
    select: { fixerId: true },
  })
  const { here } = await isPublicOnly(db, run)
  const rows = await db.accessRequest.findMany({
    where: { fixRunId: runId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  })
  return rows.map((row) => answerOf(row, here))
}

/**
 * Its session says that it cloned these. One that it was told not to clone it
 * still gets in a new session.
 */
export async function noteCloned(
  db: Db,
  run: Pick<FixRun, "id" | "fixerId">,
  names: string[],
) {
  const { here } = await isPublicOnly(db, run)
  await noteInSession(db, run.id, names, here ? { private: false } : {})
}

/** The session has these: it starts with them, or could clone them itself. */
const noteInSession = (
  db: Db,
  runId: string,
  names: string[],
  only: { private?: false } = {},
) =>
  db.accessRequest.updateMany({
    where: {
      ...only,
      fixRunId: runId,
      kind: "repository",
      state: "granted",
      name: { in: names },
    },
    data: { inSession: true },
  })

/**
 * A new session starts, with these. One that it was given and that can no longer
 * be had is over: else it would start anew for it again and again.
 */
export async function noteStart(
  db: Db,
  runId: string,
  names: string[],
  now: Date,
) {
  await noteInSession(db, runId, names)
  await db.accessRequest.updateMany({
    where: {
      fixRunId: runId,
      kind: "repository",
      state: "granted",
      name: { notIn: names },
    },
    data: { state: "cancelled", decidedAt: now },
  })
}

/** Whether it was given a repository that its session does not have. */
export const lacksRepo = async (db: Db, runId: string): Promise<boolean> =>
  (await db.accessRequest.count({
    where: {
      fixRunId: runId,
      kind: "repository",
      state: "granted",
      inSession: false,
    },
  })) > 0

/** What has become of it all, for a session that waited. Null: it asked nothing. */
export async function accessWords(db: Db, runId: string) {
  const answers = await accessOf(db, runId)
  return answers.length === 0
    ? null
    : [
        ACCESS_WORDS.words,
        ...answers.map(({ name, next }) => `- ${name}: ${next}`),
      ].join("\n")
}

/**
 * A person answers what they were shown, by its ids. A yes is only taken from a
 * browser (`lib/actions/access.ts`).
 */
export async function decideAccess(
  db: Db,
  input: { orgId: string; ids: string[]; yes: boolean; by: By },
  now: Date,
): Promise<Result<{ ids: string[] }>> {
  const { yes, by } = input
  const first = await db.accessRequest.findFirst({
    where: { id: { in: input.ids }, orgId: input.orgId },
    include: { fixRun: { select: { id: true, repoId: true } } },
  })
  if (!first) return fail("NOT_FOUND", accessErrors.answered)
  const done = await db.$transaction(
    async (tx): Promise<Result<{ ids: string[] }>> => {
      const run = await heldRun(tx, first.fixRunId)
      const rows = await tx.accessRequest.findMany({
        where: { id: { in: input.ids }, fixRunId: run.id, state: "waiting" },
        orderBy: { createdAt: "asc" },
      })
      if (isFinal(run.state) || rows.length === 0) {
        return fail("CONFLICT", accessErrors.answered)
      }
      const repos = rows.filter((row) => row.kind === "repository")
      if (yes && repos.length > 0) {
        if (run.prNumber) return fail("CONFLICT", READS.pullOpen)
        let { reads } = run
        for (const { name, why, private: hidden } of repos) {
          reads = withRead(
            { reads },
            { repo: name, why, private: hidden, given: true },
          )
        }
        await tx.fixRun.update({
          where: { id: run.id },
          data: { reads: reads! },
        })
      }
      const ids = rows.map((row) => row.id)
      await tx.accessRequest.updateMany({
        where: { id: { in: ids } },
        data: {
          state: yes ? "granted" : "declined",
          decidedBy: by.name,
          decidedAt: now,
        },
      })
      const words = ACCESS.activity[yes ? "allowed" : "declined"]
      await noteAccess(tx, run, words(rows.map((row) => row.name)), now, by)
      return ok({ ids })
    },
  )
  if (done.ok) await wakeRepo(db, first.fixRun.repoId, "access answered")
  return done
}

/** What waits for a person: all that one run asks for is one question. */
export async function accessAsked(
  db: Db,
  orgId: string,
  where: { issueId?: string } = {},
) {
  const runs = await db.fixRun.findMany({
    where: {
      orgId,
      ...where,
      accessRequests: { some: { state: "waiting" } },
    },
    orderBy: { createdAt: "asc" },
    include: {
      repo: { select: { fullName: true, private: true } },
      accessRequests: {
        where: { state: "waiting" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      },
      issue: {
        select: {
          number: true,
          title: true,
          app: {
            select: {
              name: true,
              repos: { select: { repo: { select: { private: true } } } },
            },
          },
        },
      },
    },
  })
  return runs.map(({ issue, repo, ...run }) => ({
    runId: run.id,
    runNumber: run.number,
    issueNumber: issue.number,
    issueTitle: issue.title,
    app: issue.app.name,
    /** The one it changes. */
    repo: repo.fullName,
    repoPrivate: repo.private,
    /** Whether all of the app's are. Null: not known. */
    allPrivate: allPrivate(issue.app.repos.map((link) => link.repo.private)),
    asks: run.accessRequests.map((row) => ({
      id: row.id,
      kind: row.kind,
      name: row.name,
      why: row.why,
      private: row.private,
      tier: row.tier,
      askedAt: row.createdAt.toISOString(),
    })),
  }))
}
export type AccessCard = Awaited<ReturnType<typeof accessAsked>>[number]
