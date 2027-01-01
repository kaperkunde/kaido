import { FINDING } from "@/lib/strings/findings"
import { WAIT_MARK } from "@/lib/core/fix/waits"
import { appUses } from "@/lib/core/repos/links"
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
import type { FixRun, Prisma, Repo } from "@/lib/generated/prisma/client"

/**
 * A fix that needs a change in another repository. Its session never gets to
 * write there: it asks, and that becomes an issue whose fix is a session of its
 * own in the other repository, with that one's protected paths, checks and way
 * to land. It is filed, waited for and approved like all a fixer files
 * (`findings.ts`), but for one thing: an admin may approve such changes ahead,
 * for one repository on behalf of one other (`Repo.companions`). Between the
 * repositories of one app nobody has to, nor where the people who asked for the
 * fix are trusted there too (`carriedTrust`, `origin.ts`). The one that asked goes first
 * (`comesAfter`, `issue-wait.ts`).
 */

export const CHANGE_MARK = "KAIDO-CHANGE:"

/** What a fix task says about it. */
export const CHANGE_RULES = [
  `- Your fix may need a change in another repository, which you may not make there. Where the team's instructions allow you no pull request there, ask for it with this block, at the very end of your last message, where it counts as one of the three. To only read a repository, use ${ASK_REPO_MARK} instead.`,
  `${CHANGE_MARK} <owner/name, as the code names it>`,
  "Title: <the change in one plain line>",
  "Needed: <why your fix needs it>",
  "Change: <what has to change there, and what does not>",
  "After: <only without Wait: `this fix`, or the npm name it needs from here>",
  "Interface: <exact names both sides use: functions, arguments, fields, literal strings, paths>",
  "Package: <npm name, if you need a new version of one>",
  "Wait: yes",
  "  A session of its own makes it there, once a person or the team's settings allow it. You get no access to it.",
  "  Without Wait it starts by itself once yours is merged. So do your part here, and name nothing of it as still open.",
  "  Wait is only for when you end with needs_person because your fix cannot be made or merged before that change. You then go on by yourself once it is merged, and the package published. Else leave the line out, push your fix, and name that change in your note.",
  "  If the whole issue belongs there and nothing is to change here, push nothing, end with needs_person and write `Whole: yes` instead of `Wait: yes`: Kaido hands the issue over. Neither needs a form. If fixing is off there, a person is asked to turn it on: ask once.",
  "  Its reader may not see this repository: no secrets, code beyond the interface, links, addresses or names of people, and nothing copied from a report. Check the text for that before you send it, as Kaido files it without a person. Only where you are not sure that all of it may be read there, add the line `Unsure: yes`: a person then reads it first. If the interface changes later, end with the block again, same title.",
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

/** The same whether fixing is on there or not, or why no fix can run there. */
export async function changeTarget(db: Db, orgId: string, name: string) {
  const repos = await db.repo.findMany({
    where: { orgId },
    include: {
      connection: { select: { provider: true } },
      apps: { where: { app: LIVE }, select: { appId: true } },
    },
  })
  const named = repos.filter((repo) => sameRepo(repo.fullName, name))
  const usable = named.filter(
    (repo) => repo.connection.provider === "github" && repo.apps.length > 0,
  )
  const repo = usable.find((one) => one.fixingEnabled) ?? usable[0]
  if (!repo) {
    const onForgejo =
      named.length > 0 &&
      named.every(({ connection }) => connection.provider !== "github")
    return {
      repo: null,
      reason: (onForgejo ? FINDING.unsupported : FINDING.unlinked)(name),
    }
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

const repo = {
  select: { id: true, orgId: true, fullName: true, companions: true },
} satisfies Prisma.RepoDefaultArgs

/** Whether an app that uses the repository, other than this one, always asks. */
export const othersAsk = async (db: Db, repoId: string, appId: string) =>
  (await db.app.count({
    where: {
      ...LIVE,
      id: { not: appId },
      alwaysReviewFixes: true,
      repos: { some: { repoId } },
    },
  })) > 0

/** Whether triage could send this app's fix there by itself. */
export const ownPlace = async (db: Db, repoId: string, appId: string) =>
  (await appUses(db, appId, repoId)) && !(await othersAsk(db, repoId, appId))

/**
 * Whether a fix in `repoId` is for what was found there and nowhere else, and no
 * other app that uses it always asks.
 */
export async function foundThere(
  db: Db,
  issueId: string,
  repoId: string,
): Promise<boolean> {
  const asked = await changeAskedOf(db, issueId)
  const target = await db.repo.findUnique({ where: { id: repoId } })
  if (!asked || !target || !sameRepo(asked, target.fullName)) return false
  const { appId } = await db.issue.findUniqueOrThrow({
    where: { id: issueId },
    select: { appId: true },
  })
  return !(await othersAsk(db, repoId, appId))
}

type Asker = Prisma.RepoGetPayload<typeof repo>

/**
 * The repositories that asked for this change and may not have one made in
 * `repoId` without a person: no admin listed it there, and it is not another
 * one of the app whose issue the fix is for. Null: that is not all that is in
 * the way. It is for what a fix needs, not for what one only found.
 */
export async function notListed(
  db: Db,
  issueId: string,
  repoId: string,
): Promise<{ target: string; repo: Repo; askers: Asker[] } | null> {
  const target = await db.repo.findUnique({ where: { id: repoId } })
  const rows = await db.fixerFinding.findMany({
    where: { issueId },
    select: {
      repository: true,
      aside: true,
      fixRun: { select: { repo, issue: { select: { appId: true } } } },
      pullRun: { select: { repo } },
    },
  })
  if (!target || rows.length === 0) return null
  const askers = new Map<string, Asker>()
  for (const { repository, aside, fixRun, pullRun } of rows) {
    const asker = (fixRun ?? pullRun)?.repo
    if (
      repository === null ||
      aside ||
      !sameRepo(repository, target.fullName) ||
      asker?.orgId !== target.orgId
    ) {
      return null
    }
    const free =
      asker.companions.some((name) => sameRepo(name, target.fullName)) ||
      (fixRun !== null && (await ownPlace(db, repoId, fixRun.issue.appId)))
    if (!free) askers.set(asker.id, asker)
  }
  return { target: target.fullName, repo: target, askers: [...askers.values()] }
}

/** Whether every repository that asked for this change may have it made there. */
export const approvedAhead = async (
  db: Db,
  issueId: string,
  repoId: string,
): Promise<boolean> =>
  (await notListed(db, issueId, repoId))?.askers.length === 0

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
