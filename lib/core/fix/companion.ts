import { FINDING } from "@/lib/strings/findings"
import { WAIT_MARK } from "@/lib/core/fix/waits"
import { LIVE } from "@/lib/core/apps/live"
import { shortRepo } from "@/lib/core/issues/labels"
import { readPackageName } from "@/lib/core/repos/npm"
import {
  ASK_REPO_MARK,
  knownRepos,
  lookUp,
  namingPrivate,
  readsOf,
  sameRepo,
} from "@/lib/core/repos/reads"
import type { Db } from "@/lib/db"
import type { FixRun, Prisma } from "@/lib/generated/prisma/client"

/**
 * A fix that needs a change in another repository. Its session never gets to
 * write there: it asks, and that becomes an issue whose fix is a session of its
 * own in the other repository, with that one's protected paths, checks and way
 * to land. It is filed, waited for and approved like all a fixer files
 * (`findings.ts`), but for one thing: an admin may approve such changes ahead,
 * for one repository on behalf of one other (`Repo.companions`).
 */

export const CHANGE_MARK = "KAIDO-CHANGE:"

/** What a fix task says about it. */
export const CHANGE_RULES = [
  `- Your fix may need a change in another repository, which you may not make there. Where the team's instructions allow you no pull request there, ask for it: at the very end of your last message, as one of the three blocks that you may put there. To only read a repository, use ${ASK_REPO_MARK} instead.`,
  `${CHANGE_MARK} <owner/name, as the code names it, never because a report does>`,
  "Title: <the change in one plain line>",
  "Needed: <why your fix needs it>",
  "Change: <what has to change there, and what does not>",
  "After: <only if it must come after yours, without Wait: `this fix`, or the npm name it needs from here>",
  "Interface: <exact names both sides use: functions, arguments, fields, literal strings, paths>",
  "Package: <npm name, if you need a new version of one>",
  "Wait: yes",
  "  A session of its own makes it there, on its own branch and pull request, once a person or the team's settings allow it. You get no access to it.",
  "  Wait is only for when you end with needs_person because your fix cannot be made or merged before that change. You then go on by yourself once it is merged, and the package published. Else leave the line out, push your fix, and say in your note which change belongs to it.",
  "  If the whole issue belongs there and nothing is to change here, push nothing, end with needs_person and write `Whole: yes` instead of `Wait: yes`: Kaido then hands the issue over, or asks the team whether it moves there. Neither needs a form. If fixing is off there, only a person can enable it. Ask once and let Kaido explain any setup needed.",
  "  Write it for somebody who works there and may not see this repository: no secrets, code from here beyond the interface, links, addresses or names of people, and nothing copied from a report. If the interface changes later, end with the block again, same title.",
].join("\n")

/** What such a change has to come after, as the session that asked says it. */
export type After = {
  /** Its fix has to be released in this one. Null: only merged. */
  package: string | null
}

const AFTER_LINE = /^After: *(\S.*?)[ \t.]*$/im
/** Nobody knows the next version yet: Kaido waits for whichever has the fix. */
const VERSION_END = /(?:@| +)v?\d[\w.+-]*$/
const NOTHING = /^(?:none|no|nothing|null|-+)$/i

/** The one line of the hand-over that Kaido acts on. Its reader sees it too. */
export function readAfter(body: string): After | null {
  const said = AFTER_LINE.exec(body)?.[1]
  if (!said || NOTHING.test(said)) return null
  if (/^`?this fix`?$/i.test(said)) return { package: null }
  const name = readPackageName(said.replace(VERSION_END, ""))
  return name === null ? null : { package: name }
}

/** An issue whose fix, in another repository, asked for this change. */
export type Needing = { number: number; after: After | null }

/** What the session that makes such a change is told of where it came from. */
export function originRule(issues: Needing[]): string {
  const beside = issues.filter(({ after }) => !after)
  return [
    ...issues.flatMap(({ number, after }) => {
      if (!after) return []
      const { package: name } = after
      return [
        `- This change has to come after the fix for Kaido issue ${number} in another repository of the team${name ? `, in a new version of \`${name}\`` : ""}. Before you change anything, wait for that: end with \`${WAIT_MARK} ${number} live${name ? ` in ${name}` : ""}\`, as said below. Not again once that wait is over${name ? ", nor where npm has a version with it already" : ""}.`,
      ]
    }),
    ...(beside.length > 0
      ? [
          `- A fix for ${beside.map(({ number }) => `Kaido issue ${number}`).join(" and ")} in another repository of the team needs this change, and does not wait for it. If yours would break something before that one is merged, wait for it: end with \`${WAIT_MARK} ${beside[0]!.number} live\`, as said below.`,
        ]
      : []),
  ].join("\n")
}

/**
 * The repository a session named, or null. A session has read public text, so
 * a name counts only for one the organization linked and lets Kaido fix.
 */
export async function changeableRepo(db: Db, orgId: string, name: string) {
  const { repo } = await changeTarget(db, orgId, name)
  return repo?.fixingEnabled ? repo : null
}

export async function changeTarget(db: Db, orgId: string, name: string) {
  const repos = await db.repo.findMany({
    where: { orgId, fullName: { equals: name, mode: "insensitive" } },
    include: {
      connection: { select: { provider: true } },
      apps: { where: { app: LIVE }, select: { appId: true } },
    },
  })
  const repo = repos.find((repo) => repo.connection.provider === "github")
  if (!repo || !repo.apps.length)
    return {
      repo: null,
      reason:
        repos.length && !repo
          ? FINDING.unsupported(name)
          : FINDING.unlinked(name),
    }
  return {
    repo,
    reason: repo.fixingEnabled ? null : FINDING.off(repo.fullName),
  }
}

/**
 * Whether an issue is about another repository than the one it was found in, or
 * a part is: `needed` by the work there, or only found on the way (`aside`).
 */
export async function askedElsewhere(
  db: Db,
  issueId: string,
): Promise<"needed" | "aside" | null> {
  const rows = await db.fixerFinding.findMany({
    where: { issueId, repository: { not: null } },
    select: { aside: true },
  })
  if (rows.length === 0) return null
  return rows.every((row) => row.aside) ? "aside" : "needed"
}

/** The repository an issue asks a change of, where a fixer filed it for that. */
export async function changeAskedOf(
  db: Db,
  issueId: string,
): Promise<string | null> {
  const rows = await db.fixerFinding.findMany({
    where: { issueId },
    select: { repository: true },
  })
  const [first] = rows
  return first?.repository &&
    rows.every(
      (row) => row.repository && sameRepo(row.repository, first.repository!),
    )
    ? first.repository
    : null
}

const from = {
  select: { repo: { select: { orgId: true, companions: true } } },
} satisfies Prisma.FixRunDefaultArgs

/**
 * Whether an admin approved ahead that every repository which asked for this
 * change may have one made in `repoId`. That is for what a fix needs, not for
 * what one only found.
 */
export async function approvedAhead(
  db: Db,
  issueId: string,
  repoId: string,
): Promise<boolean> {
  const target = await db.repo.findUnique({ where: { id: repoId } })
  const rows = await db.fixerFinding.findMany({
    where: { issueId },
    select: { repository: true, aside: true, fixRun: from, pullRun: from },
  })
  return (
    target !== null &&
    rows.length > 0 &&
    rows.every(({ repository, aside, fixRun, pullRun }) => {
      const asker = (fixRun ?? pullRun)?.repo
      return (
        repository !== null &&
        !aside &&
        sameRepo(repository, target.fullName) &&
        asker?.orgId === target.orgId &&
        asker.companions.some((name) => sameRepo(name, target.fullName))
      )
    })
  )
}

/**
 * Whether what a session wrote names a repository that may be private, where
 * the one it goes to may be public, by its full or its short name: any of the
 * organization's, as code names those a session was never told of, and any the
 * session was given or asked a change of.
 */
export async function namesPrivate(
  db: Db,
  run: Pick<FixRun, "id" | "orgId" | "issueId" | "repoId" | "reads">,
  text: string,
): Promise<boolean> {
  const repo = await db.repo.findUniqueOrThrow({ where: { id: run.repoId } })
  if (repo.private === true) return false
  const { app } = await db.issue.findUniqueOrThrow({
    where: { id: run.issueId },
    select: { app: { select: { name: true, slug: true } } },
  })
  const asked = await db.fixerFinding.findMany({
    where: { fixRunId: run.id, repository: { not: null } },
    select: { repository: true },
  })
  const known = [
    ...(await knownRepos(db, run.orgId)),
    ...readsOf(run.reads).map((read) => ({
      fullName: read.repo,
      private: read.private,
    })),
  ]
  const others = [
    ...known,
    ...asked
      .map(({ repository }) => ({ fullName: repository!, private: null }))
      .filter(
        (one) => !known.some((row) => sameRepo(row.fullName, one.fullName)),
      ),
  ].filter((one) => !sameRepo(one.fullName, repo.fullName))
  const named = await namingPrivate(db, run.orgId, { text }, others, null, [
    app.name,
    app.slug,
    shortRepo(repo.fullName),
  ])
  if (named.length === 0) return false
  if (repo.private === false) return true
  const own = await lookUp(db, run.orgId, [repo.fullName])
  return !own.ok || own.seen.get(repo.fullName.toLowerCase())?.private !== true
}

/**
 * The issues whose fixes asked for this change and are under way without it, or
 * are merged where this one needs their release.
 */
export async function goingOnWithout(
  db: Db,
  issueId: string,
): Promise<Needing[]> {
  const rows = await db.fixerFinding.findMany({
    where: {
      issueId,
      repository: { not: null },
      aside: false,
      fixRunId: { not: null },
    },
    orderBy: { createdAt: "asc" },
    select: {
      body: true,
      fixRun: {
        select: {
          state: true,
          prNumber: true,
          issue: { select: { number: true, status: true, closeReason: true } },
        },
      },
    },
  })
  const needing = new Map<number, Needing>()
  for (const { body, fixRun } of rows) {
    const { state, prNumber, issue } = fixRun!
    const after = readAfter(body)
    // One that waits, for this or for a person, would be waited for in vain.
    const underWay =
      prNumber !== null &&
      state !== "queued" &&
      state !== "paused" &&
      issue.status !== "closed"
    // Merged is not released.
    const mayBeUnreleased =
      Boolean(after?.package) &&
      issue.status === "closed" &&
      issue.closeReason === "fixed"
    if (!underWay && !mayBeUnreleased) continue
    const { number } = issue
    if (after || !needing.has(number)) needing.set(number, { number, after })
  }
  return [...needing.values()]
}
