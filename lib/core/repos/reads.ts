import { fail, ok, type Result } from "@kaperkunde/next-kit"
import { z } from "zod"

import { LIVE } from "@/lib/core/apps/live"
import { READS_MAX } from "@/lib/core/contracts/reads"
import type { Reads } from "@/lib/core/contracts/verdict"
import { adapterFor } from "@/lib/core/forge/adapters"
import { oneLine } from "@/lib/core/fix/cut"
import { parseRepoName } from "@/lib/core/forge/repo-name"
import { usedBy } from "@/lib/core/repos/links"
import type { Db } from "@/lib/db"
import type { FixRun, Repo } from "@/lib/generated/prisma/client"

/**
 * The repositories a fix session gets to read beside the one it fixes. A report
 * is untrusted and may steer whoever picks them, and what a session reads can
 * end up in what it pushes. So the AI issue reviewer picks from a list, a
 * person approves what could leak (`needsPerson`), and every name is one the
 * organization's GitHub connections see.
 */

/** Of what is said about one, in characters. */
export const HOLDS_MAX = 300

const readRepo = z.object({
  repo: z.string(),
  why: z.string().optional(),
  /** Null: the forge did not say. */
  private: z.boolean().nullable(),
  /** A session asks for it; nobody has given it. */
  asked: z.boolean().optional(),
  /** The fix needs a change there too, which another session makes. */
  changes: z.boolean().optional(),
  /** A person gave it to this run. */
  given: z.boolean().optional(),
  /** Asked for by a session, and public: given at once (`fix/access.ts`). */
  open: z.boolean().optional(),
  /** The same for a private one that is linked, beside a private repository. */
  inside: z.boolean().optional(),
  /**
   * Every session of the organization has it, or every fix of the app: nobody
   * chose it for this one.
   */
  always: z.boolean().optional(),
  /** A session asked for it: the next one starts with it (`isAttached`). */
  attach: z.boolean().optional(),
  /** The session may change it itself, which takes write access. */
  changeable: z.boolean().optional(),
})
export type ReadRepo = z.infer<typeof readRepo>

/** What `Verdict.reads` or `FixRun.reads` holds. */
export function readsOf(value: unknown): ReadRepo[] {
  const parsed = z.array(readRepo).safeParse(value)
  return parsed.success ? parsed.data : []
}

/**
 * Whether a session starts with it. One that is attached brings its CLAUDE.md
 * into every turn, and a session with several repositories does not load its
 * own `.mcp.json`. So a session clones a public one itself, when it needs it.
 * Attached are those it may not be able to clone, those that may need a change
 * or that it may change, and those a session asked for, as one may do that
 * cannot clone them.
 */
export const isAttached = (
  read: Pick<ReadRepo, "private" | "changes" | "attach" | "changeable">,
): boolean =>
  read.private !== false ||
  read.changes === true ||
  read.attach === true ||
  read.changeable === true

/** The same, where the session may change nothing in it. */
export function readOnly<T extends Pick<ReadRepo, "changeable">>(read: T): T {
  const only = { ...read }
  delete only.changeable
  return only
}

/** As a verdict names them: what every session has needs no naming. */
export const asReads = (rows: ReadRepo[]): Reads =>
  rows
    .filter((row) => !row.asked && !row.always)
    .map(({ repo, why, changes }) => ({
      repo,
      ...(why ? { why } : {}),
      ...(changes ? { changes } : {}),
    }))

/** For a suggested fix: nothing said where there are none. */
export function suggestReads(rows: ReadRepo[]): { reads?: Reads } {
  const reads = asReads(rows)
  return reads.length > 0 ? { reads } : {}
}

export const sameRepo = (a: string, b: string) =>
  a.toLowerCase() === b.toLowerCase()

export type ReadOption = {
  fullName: string
  private: boolean | null
  /** What it holds: in an admin's words, or else as the forge describes it. */
  holds: string
  /** On the app's own list or the organization's, or linked to the app. */
  own: boolean
  /**
   * On the organization's list, or linked to the app: every fix has it, if it
   * may.
   */
  always?: boolean
  /** The apps that use it. */
  apps: string[]
}

/** The lists of an organization: its own, and those of its apps. */
const listsOf = (orgId: string) => ({ OR: [{ orgId }, { app: { orgId } }] })

/** What may be offered for a fix, by app: the app's own first. */
export async function readOptions(
  db: Db,
  orgId: string,
): Promise<(appId: string) => ReadOption[]> {
  const [linked, listed] = await Promise.all([
    db.repo.findMany({
      where: { orgId, connection: { provider: "github" } },
      orderBy: { fullName: "asc" },
      include: {
        apps: {
          where: { app: LIVE },
          include: { app: { select: { name: true } } },
        },
      },
    }),
    db.appReadRepo.findMany({
      where: listsOf(orgId),
      orderBy: { fullName: "asc" },
    }),
  ])
  // What the app's own list says of a repository counts for more.
  const every = listed.filter((row) => row.appId === null)
  return (appId) => {
    const options = new Map<string, ReadOption>()
    // An admin's words anywhere count for more than the forge's.
    const about = new Map<string, string>()
    for (const row of linked) {
      const key = row.fullName.toLowerCase()
      const before = options.get(key)
      about.set(key, row.about || (about.get(key) ?? ""))
      const own =
        before?.own === true || row.apps.some((link) => link.appId === appId)
      options.set(key, {
        fullName: row.fullName,
        private: before?.private ?? row.private,
        holds: row.holds || (before?.holds ?? ""),
        own,
        ...(own ? { always: true } : {}),
        apps: [
          ...new Set([
            ...(before?.apps ?? []),
            ...row.apps.map((link) => link.app.name),
          ]),
        ],
      })
    }
    for (const row of [
      ...every,
      ...listed.filter((one) => one.appId === appId),
    ]) {
      const key = row.fullName.toLowerCase()
      const before = options.get(key)
      about.set(key, row.about || (about.get(key) ?? ""))
      options.set(key, {
        fullName: row.fullName,
        private: before?.private ?? row.private,
        holds: row.holds || (before?.holds ?? ""),
        own: true,
        ...(row.appId === null || before?.always ? { always: true } : {}),
        apps: before?.apps ?? [],
      })
    }
    return [...options]
      .map(([key, option]) => ({
        ...option,
        holds: option.holds || (about.get(key) ?? ""),
      }))
      .sort((a, b) => Number(b.own) - Number(a.own))
  }
}

/**
 * Those that may be told of. What a session or the AI issue reviewer is shown
 * can be got out of it by whoever wrote a report. So unless trusted people
 * alone did, that is only what is public, and the app's own.
 */
export const mayBeShown = (option: ReadOption, trusted: boolean): boolean =>
  trusted || option.own || option.private === false

/**
 * Every repository an organization has in Kaido, each once: linked, also from
 * another forge, or on its own list or that of any of its apps.
 */
export async function knownRepos(
  db: Db,
  orgId: string,
): Promise<{ fullName: string; private: boolean | null }[]> {
  const select = { fullName: true, private: true }
  const [linked, listed] = await Promise.all([
    db.repo.findMany({ where: { orgId }, select }),
    db.appReadRepo.findMany({ where: listsOf(orgId), select }),
  ])
  const known = new Map<string, (typeof linked)[number]>()
  for (const row of [...linked, ...listed]) {
    const key = row.fullName.toLowerCase()
    const before = known.get(key)
    known.set(key, { ...row, private: before?.private ?? row.private })
  }
  return [...known.values()]
}

/** It may have been made private since it was stored. Null: ask again later. */
export async function isPublicNow(
  db: Db,
  repo: Pick<Repo, "orgId" | "fullName" | "private">,
): Promise<boolean | null> {
  if (repo.private !== false) return false
  const now = await lookUp(db, repo.orgId, [repo.fullName])
  if (!now.ok) return null
  return now.seen.get(repo.fullName.toLowerCase())?.private === false
}

/**
 * Reads anew what the forge says of the repositories an organization has here:
 * whether each is private, and its description. What was known stays where it
 * does not answer.
 */
export async function refreshRepos(db: Db, orgId: string): Promise<void> {
  const known = await knownRepos(db, orgId)
  if (known.length === 0) return
  await lookUp(
    db,
    orgId,
    known.map((repo) => repo.fullName),
  )
}

type Seen = { fullName: string; private: boolean }

/**
 * The named repositories as the organization's GitHub connections see them
 * now, by lower-case name. One that is not there cannot be seen. It fails only
 * when a connection that did not answer might have shown one.
 */
export async function lookUp(
  db: Db,
  orgId: string,
  names: string[],
): Promise<Result<{ seen: Map<string, Seen> }>> {
  const wanted = new Set(names.map((name) => name.toLowerCase()))
  const connections = await db.forgeConnection.findMany({
    where: { orgId, provider: "github" },
    orderBy: { createdAt: "asc" },
  })
  const seen = new Map<string, Seen>()
  let silent: string | null = null
  for (const connection of connections) {
    if (seen.size === wanted.size) break
    const adapter = await adapterFor(db, connection)
    const listed = adapter.ok ? await adapter.forge.listRepositories() : adapter
    if (!listed.ok) {
      silent = listed.message
      continue
    }
    await noteSeen(db, orgId, listed.repositories)
    for (const { fullName, private: hidden } of listed.repositories) {
      const key = fullName.toLowerCase()
      if (wanted.has(key)) seen.set(key, { fullName, private: hidden })
    }
  }
  return silent !== null && seen.size < wanted.size
    ? fail("UNAVAILABLE", silent)
    : ok({ seen })
}

/** The screens never ask the forge, so what it says is kept. */
async function noteSeen(
  db: Db,
  orgId: string,
  seen: (Seen & { description?: string })[],
) {
  const said = new Map(
    seen.map((row) => [row.fullName.toLowerCase(), row.private]),
  )
  const select = { id: true, fullName: true, private: true, about: true }
  // Compared here: `_` in a name is a wildcard to a match without case.
  const changed = (
    rows: { id: string; fullName: string; private: boolean | null }[],
    hidden: boolean,
  ) => ({
    id: {
      in: rows
        .filter(
          (row) =>
            row.private !== hidden &&
            said.get(row.fullName.toLowerCase()) === hidden,
        )
        .map((row) => row.id),
    },
  })
  const repos = await db.repo.findMany({ where: { orgId }, select })
  const listed = await db.appReadRepo.findMany({
    where: listsOf(orgId),
    select,
  })
  for (const hidden of [true, false]) {
    const data = { private: hidden }
    await db.repo.updateMany({ where: changed(repos, hidden), data })
    await db.appReadRepo.updateMany({ where: changed(listed, hidden), data })
  }
  const described = new Map(
    seen.map((row) => [
      row.fullName.toLowerCase(),
      oneLine(row.description ?? "", HOLDS_MAX),
    ]),
  )
  const news = (rows: { id: string; fullName: string; about: string }[]) =>
    rows.flatMap((row) => {
      const about = described.get(row.fullName.toLowerCase())
      return about === undefined || about === row.about
        ? []
        : [{ where: { id: row.id }, data: { about } }]
    })
  for (const change of news(repos)) await db.repo.updateMany(change)
  for (const change of news(listed)) await db.appReadRepo.updateMany(change)
}

/** Whether a text has a name in it, as whole words, however it is joined. */
function says(text: string, name: string): boolean {
  const words = name.toLowerCase().match(/[\p{L}\p{N}]+/gu)
  if (!words) return false
  const pattern = words.join("[^\\p{L}\\p{N}]*")
  return new RegExp(
    `(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`,
    "iu",
  ).test(text.normalize("NFKC").replace(/\p{Cf}/gu, ""))
}

/** Whether a text has exactly this owner/name in it, and not a longer one. */
export const namesRepo = (text: string, fullName: string): boolean =>
  new RegExp(
    `(?<![\\w./-])${fullName.replace(/[.]/g, "\\.")}(?![\\w/-]|\\.\\w)`,
    "i",
  ).test(text)

/**
 * Which of these texts name a repository that is not public and that `shown`,
 * what the AI issue reviewer read, names in full. Null: whoever wrote them can
 * know of any. `plain` are short names that anybody may hear, such as the app's
 * own name.
 */
export async function namingPrivate<K extends string>(
  db: Db,
  orgId: string,
  texts: Record<K, string | null | undefined>,
  repos: { fullName: string; private: boolean | null }[],
  shown: string | null,
  plain: string[],
): Promise<K[]> {
  const short = (name: string) => name.slice(name.indexOf("/") + 1)
  const names = (text: string, fullName: string) =>
    says(text, fullName) ||
    (!plain.some((word) => sameRepo(word, short(fullName))) &&
      says(text, short(fullName)))
  const entries = (Object.entries(texts) as [K, string | null | undefined][])
    .flatMap(([key, text]) => (text ? [{ key, text }] : []))
    .map(({ key, text }) => ({
      key,
      found: repos.filter(
        (repo) =>
          repo.private !== false &&
          (shown === null || says(shown, repo.fullName)) &&
          names(text, repo.fullName),
      ),
    }))
  const unknown = entries.flatMap(({ found }) =>
    found.filter((repo) => repo.private === null).map((repo) => repo.fullName),
  )
  // Not known counts as private, so ask before a person is asked for nothing.
  const looked = unknown.length > 0 ? await lookUp(db, orgId, unknown) : null
  const isPublic = (name: string) =>
    looked?.ok === true &&
    looked.seen.get(name.toLowerCase())?.private === false
  return entries
    .filter(({ found }) => found.some((repo) => !isPublic(repo.fullName)))
    .map(({ key }) => key)
}

type Fixed = { fullName: string }

export type Checked = {
  reads: ReadRepo[]
  /** Named, but not to be seen. */
  gone: string[]
  /** Whether the repository being fixed is private. Null: nobody knows. */
  fixedPrivate: boolean | null
}

/** Holds names against the forge: spelled as it spells them, each once. */
export async function checkReads(
  db: Db,
  orgId: string,
  fixed: Fixed,
  reads: (Reads[number] &
    Pick<
      ReadRepo,
      "asked" | "given" | "open" | "inside" | "always" | "attach"
    >)[],
): Promise<Result<Checked>> {
  const once = reads.filter(
    (read, index) =>
      !sameRepo(read.repo, fixed.fullName) &&
      reads.findIndex((other) => sameRepo(other.repo, read.repo)) === index,
  )
  if (once.length === 0) {
    return ok({ reads: [], gone: [], fixedPrivate: null })
  }
  const found = await lookUp(db, orgId, [
    fixed.fullName,
    ...once.map((read) => read.repo),
  ])
  if (!found.ok) return found
  const { seen } = found
  const at = (name: string) => seen.get(name.toLowerCase())
  return ok({
    reads: once.flatMap((read) => {
      const row = at(read.repo)
      return row ? [{ ...read, repo: row.fullName, private: row.private }] : []
    }),
    gone: once.filter((read) => !at(read.repo)).map((read) => read.repo),
    fixedPrivate: at(fixed.fullName)?.private ?? null,
  })
}

/**
 * The ones a person has to approve when a report that is not trusted could
 * have steered the choice: those outside the app's own list, and private ones
 * for a fix that may be public. What is not known counts as the worse. A public
 * one that is not attached (`isAttached`) needs nobody: a session may clone it
 * without asking.
 */
export function needsPerson(
  checked: Pick<Checked, "reads" | "fixedPrivate">,
  options: ReadOption[],
): ReadRepo[] {
  const own = (name: string) =>
    options.some((option) => option.own && sameRepo(option.fullName, name))
  return checked.reads.filter(
    (read) =>
      (!own(read.repo) && isAttached(read)) ||
      (read.private !== false && checked.fixedPrivate !== true),
  )
}

export type SessionReads = {
  /** With what each holds. */
  reads: (ReadRepo & { holds: string })[]
  fixedPrivate: boolean | null
  /** Those it goes without. */
  left: string[]
}

/** An admin gave these to every session of the organization. */
async function forEverySession(db: Db, orgId: string) {
  const rows = await db.appReadRepo.findMany({
    where: { orgId },
    orderBy: { fullName: "asc" },
  })
  return rows.map((row) => ({ repo: row.fullName, always: true }))
}

/** The repositories of the issue's app: each fix for it has them all. */
async function ofApp(db: Db, appId: string) {
  const rows = await db.repo.findMany({
    where: { ...usedBy(appId), connection: { provider: "github" } },
    orderBy: { fullName: "asc" },
  })
  return rows.map((row) => ({ repo: row.fullName, always: true }))
}

/**
 * What a session starts with, as things stand now: what was chosen for it, then
 * the app's own repositories and what every session has. It goes without those
 * no longer to be seen, and, in a run no person decided and nobody trusted asked
 * for, without those a person would have to approve by now. Nobody looked at this one when the app or the
 * organization was given a repository, so a private one never goes beside a
 * public one.
 */
export async function readsForSession(
  db: Db,
  run: Pick<FixRun, "orgId" | "reads" | "verdictId" | "trustedPerson"> & {
    /** Null: no issue is behind it. */
    issueId: string | null
  },
  fixed: Fixed,
): Promise<Result<SessionReads>> {
  const issue =
    run.issueId === null
      ? null
      : await db.issue.findUniqueOrThrow({
          where: { id: run.issueId },
          select: { appId: true },
        })
  const checked = await checkReads(db, run.orgId, fixed, [
    // An earlier session's: the lists, and what it may change, may be others now.
    ...readsOf(run.reads)
      .filter((read) => !read.always)
      .map(readOnly),
    ...(issue ? await ofApp(db, issue.appId) : []),
    ...(await forEverySession(db, run.orgId)),
  ])
  if (!checked.ok) return checked
  const { gone, fixedPrivate } = checked
  const reads = checked.reads.filter(
    (read) => !read.always || read.private === false || fixedPrivate === true,
  )
  if (reads.length === 0) return ok({ reads: [], fixedPrivate, left: gone })
  const options = (await readOptions(db, run.orgId))(issue?.appId ?? "")
  const decided =
    run.trustedPerson !== null ||
    (await db.verdict.count({
      where: { id: run.verdictId ?? "", source: "human" },
    })) > 0
  const held = decided
    ? []
    : needsPerson({ reads, fixedPrivate }, options).filter(
        (read) =>
          !read.given &&
          !(read.open && read.private === false) &&
          !(read.inside && fixedPrivate === true),
      )
  return ok({
    reads: reads
      .filter((read) => !held.includes(read))
      .map((read) => ({
        ...read,
        holds:
          options.find((option) => sameRepo(option.fullName, read.repo))
            ?.holds ?? "",
      })),
    fixedPrivate,
    left: [...gone, ...held.map((read) => read.repo)],
  })
}

/**
 * For a session on a pull request: what was chosen for the fix that opened it,
 * and what every session has. Nobody chose any for one that is not the fixer's.
 */
export async function readsForPull(
  db: Db,
  pull: { repoId: string; prNumber: number },
  fixed: Fixed & { orgId: string },
): Promise<Result<SessionReads>> {
  const run = await db.fixRun.findFirst({
    where: { repoId: pull.repoId, prNumber: pull.prNumber },
    orderBy: { number: "desc" },
  })
  const nobodys = {
    orgId: fixed.orgId,
    issueId: null,
    reads: null,
    verdictId: null,
    trustedPerson: null,
  }
  return readsForSession(db, run ?? nobodys, fixed)
}

/** What an answer gives a run that waits, and its session does not have. */
export const readsAdded = (had: unknown, given: unknown): boolean =>
  readsOf(given).some(
    (read) => !readsOf(had).some((row) => sameRepo(row.repo, read.repo)),
  )

export const ASK_REPO_MARK = "KAIDO-REPOSITORY:"

/** The repositories a session's question names on lines of their own. */
export function reposAskedFor(note: string | null): string[] {
  const names = (note ?? "").split("\n").flatMap((line) => {
    const text = line.trim()
    if (!text.startsWith(ASK_REPO_MARK)) return []
    return parseRepoName(text.slice(ASK_REPO_MARK.length)) ?? []
  })
  return [...new Set(names)].slice(0, READS_MAX)
}

/**
 * What the answer to a session's question starts from: what its run had, and
 * what it asks for. A session has read public text, so a name counts only
 * when the forge shows it, and a person gives it.
 */
export async function readsAfter(
  db: Db,
  orgId: string,
  fixed: Fixed,
  run: { reads: unknown; abandonNote: string | null; prNumber: number | null },
): Promise<{ reads: ReadRepo[]; notSeen: boolean }> {
  const had = readsOf(run.reads)
  // One with an open pull request only goes on in the session it has.
  const asks = (run.prNumber ? [] : reposAskedFor(run.abandonNote)).filter(
    (name) => !had.some((read) => sameRepo(read.repo, name)),
  )
  const checked = await checkReads(
    db,
    orgId,
    fixed,
    asks.map((repo) => ({ repo, asked: true })),
  )
  // Without an answer from the forge the question stands in words alone.
  if (!checked.ok) return { reads: had, notSeen: false }
  return {
    reads: [...had, ...checked.reads],
    notSeen: checked.gone.length > 0,
  }
}

/** What the screens show beside a decision that waits. */
export function readsShown(
  verdict: { reads: unknown } | null | undefined,
  recommended: { kind: string; reads?: Reads } | null,
  options: ReadOption[],
) {
  const named: ReadRepo[] = (recommended?.reads ?? []).map((read) => ({
    ...read,
    private:
      options.find((option) => sameRepo(option.fullName, read.repo))?.private ??
      null,
  }))
  const kept = readsOf(verdict?.reads)
  const reads = recommended ? named : kept.filter((read) => !read.asked)
  const view = (read: ReadRepo) => ({
    repo: read.repo,
    why: read.why ?? null,
    private: read.private,
  })
  return {
    reads: reads.map(view),
    asks: kept.filter((read) => read.asked).map(view),
  }
}
