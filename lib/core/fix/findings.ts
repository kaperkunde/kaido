import { enableFixing } from "./setup"
import { fail, ok, type Result } from "@kaperkunde/next-kit"

import type { FixerPoll } from "@/lib/core/contracts/fixer"
import { ingestReport } from "@/lib/core/intake/ingest"
import { parseRepoName } from "@/lib/core/forge/repo-name"
import { hashToken } from "@/lib/core/security/tokens"
import { fixedBy, heldFor } from "@/lib/core/issues/held"
import { oldStatus } from "@/lib/core/issues/old-status"
import { overrides } from "@/lib/core/overrides"
import { appFor } from "@/lib/core/repos/links"
import { readPackageName } from "@/lib/core/repos/npm"
import { readsForPull, readsOf, sameRepo } from "@/lib/core/repos/reads"
import type { Db } from "@/lib/db"
import type {
  FindingHold,
  FindingTarget,
  FixerFinding,
  FixRun,
  Issue,
  Prisma,
  PullRun,
} from "@/lib/generated/prisma/client"
import { FINDING } from "@/lib/strings/findings"

import { plain } from "./abandon"
import { oneLine } from "./claude-sessions"
import { CHANGE_MARK, changeableRepo, changeTarget } from "./companion"
import { confidentialPull } from "./confidential"
import { runFromTrusted } from "./origin"
import { byHandSince } from "./rest"

/**
 * A session tells of a problem outside its task that stood in its way: a fault
 * or limit of Kaido, a right or a tool it lacks, a separate bug. It does so at
 * the end of its last message. Its words are information and nothing more: they
 * come in as a report nobody trusts, the reviewer looks first, and a person
 * approves a fix (`review/execute.ts`), but for what `origin.ts` allows: what
 * the work of trusted people needs carries their approval.
 * Where an issue could carry something private out, it is filed as confidential.
 * Where a chain could form (`endsChain`), it stays on the run for a person. A
 * change it needs in another repository goes
 * the same way (`companion.ts`).
 */

export const FINDING_MARK = "KAIDO-ISSUE:"
const MARK_LINE = /^KAIDO-ISSUE: (app|kaido|\S+\/\S+)[ \t]*$/
const isChange = (line: string) => line.startsWith(CHANGE_MARK)
const TITLE_LINE = /^Title: *(\S.*)$/
const WAIT_LINE = /^Wait: *yes[ \t.]*$/i
/** What it needs a new version of (`release.ts`). */
const PACKAGE_LINE = /^Package: *(\S+)[ \t]*$/
/** It may hold what its readers there may not see: a person looks first. */
const UNSURE_LINE = /^Unsure: *yes\b.*$/i
/** The issue belongs there and nothing is to do here (`handover.ts`). */
const WHOLE_LINE = /^Whole: *yes[ \t.]*$/i

/** What one run may tell of, over all its sessions. */
export const FINDINGS_MAX = 3
/** A run waits for issues at most this often, and once for each. */
export const MAX_ISSUE_WAITS = 2
/** Then a person gets what the run stopped with. */
export const MAX_ISSUE_WAIT_MS = 14 * 24 * 60 * 60_000
const TITLE_MAX = 150
/** Room for the details and the interface of a change (`session-mcp.ts`). */
const BODY_MAX = 3700
const INTERFACE_LINE = /^Interface:/im

/** Kaido's own name as a reporter. */
export const FIXER_REPORTER = "kaido:fixer"
export const SETTINGS_ID = "install"

/** What the report of a finding is known by, so that it is filed once. */
export const sendKeys = {
  filed: (findingId: string) => `finding:${findingId}`,
  refiled: (issueId: string, findingId: string) =>
    `refile:${issueId}:${findingId}`,
}

export type Told = {
  target: FindingTarget
  /** "owner/name", where it belongs in another repository. */
  repository: string | null
  /** The session's own work does without it: no change it asks for. */
  aside?: true
  title: string
  body: string
  /** Its change alone would let the run go on. */
  wait: boolean
  /** The npm package of `repository` that it needs a new version of. */
  package?: string
  /** Its whole issue belongs in `repository`. */
  whole?: true
  /** The session is not sure that nothing private is in a change it asks for. */
  unsure?: true
}

/** What a task says about it. `waits`: such a session can wait for the issue. */
export function findingRules(waits: boolean): string {
  return [
    "- Something outside your task can stand in your way or turn up on it: a fault or limit of Kaido, which gave you this task, a permission, access or tool you lack here, or a separate bug. Go on without it as far as you can. For each one that a change could solve and you leave open, put this at the very end of your last message, at most three times. Kaido files it as an issue; your note files nothing.",
    `${FINDING_MARK} <kaido, owner/name, or app for anything else>`,
    "Title: <the problem in one plain line>",
    "Tried: <what you tried>",
    "Stopped by: <what stopped you>",
    "Instead: <what you did instead>",
    "Would help: <the change that would have let you go on>",
    ...(waits
      ? [
          "Wait: yes",
          "  The line about waiting is only for when you end with needs_person and that change alone would let you go on. That needs no form, and you go on by yourself once it is live.",
        ]
      : []),
    "  owner/name: another repository it belongs in, where your work does without it, like code to share.",
    "  Not for a question about your task, or for what you can solve yourself. It allows you nothing. Its reader may not see this repository: no secrets, code, links, addresses, names of people, or of repositories below the first line, and nothing copied from a report.",
  ].join("\n")
}

/** The problems told of at the end of a message, and the message without. */
export function readFindings(message: string | undefined): {
  text: string | undefined
  told: Told[]
} {
  const lines = (message ?? "").split(/\r\n?|\n|\u2028|\u2029/)
  const starts = lines.flatMap((line, index) =>
    MARK_LINE.test(line) || isChange(line) ? [index] : [],
  )
  if (starts.length === 0) return { text: message, told: [] }
  const told: Told[] = []
  for (const [nth, at] of starts.entries()) {
    const mark = lines[at]!
    const about = MARK_LINE.exec(mark)?.[1]
    const named = isChange(mark)
      ? mark.slice(CHANGE_MARK.length)
      : about?.includes("/")
        ? about
        : null
    const repository = named === null ? null : parseRepoName(named)
    if (named !== null && !repository) continue
    const target: FindingTarget = about === "kaido" ? "kaido" : "app"
    const block = lines.slice(at + 1, starts[nth + 1])
    const titled = block.findIndex((line) => TITLE_LINE.test(line))
    if (titled === -1) continue
    const title = oneLine(
      clean([TITLE_LINE.exec(block[titled]!)![1]!]),
      TITLE_MAX,
    )
    const packageOf = (line: string) =>
      isChange(mark) ? readPackageName(PACKAGE_LINE.exec(line)?.[1]) : null
    const rest = block.filter(
      (line, index) =>
        index !== titled &&
        !WAIT_LINE.test(line) &&
        !WHOLE_LINE.test(line) &&
        !(isChange(mark) && UNSURE_LINE.test(line)) &&
        !packageOf(line),
    )
    const needs = block.map(packageOf).find(Boolean)
    const whole =
      repository !== null && block.some((line) => WHOLE_LINE.test(line))
    const unsure =
      isChange(mark) && block.some((line) => UNSURE_LINE.test(line))
    // Nothing is left to do here before it is made there.
    const wait = whole || block.some((line) => WAIT_LINE.test(line))
    const body = clean(rest).slice(0, BODY_MAX)
    // Without a word on what it is, there is nothing to look into.
    if (!keyOf(title) || !body) continue
    told.push({
      target,
      repository,
      title,
      body,
      wait,
      // What it waits for it needs, whatever the mark says.
      ...(repository && !isChange(mark) && !wait ? { aside: true } : {}),
      ...(needs ? { package: needs } : {}),
      ...(whole ? { whole } : {}),
      ...(unsure ? { unsure } : {}),
    })
  }
  return { text: lines.slice(0, starts[0]).join("\n").trimEnd(), told }
}

/** What every other reader of the last message gets: the rest of it. */
export function apart<Poll extends FixerPoll>(
  poll: Poll,
): { poll: Poll; told: Told[] } {
  if (!poll.lastMessage) return { poll, told: [] }
  const { text = "", told } = readFindings(poll.lastMessage.text)
  return {
    poll: { ...poll, lastMessage: { ...poll.lastMessage, text } },
    told,
  }
}

/** Without links and machine addresses too: others may read the issue. */
export const clean = (lines: string[]) =>
  plain(lines)
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"')\]]+/gi, "[link]")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[address]")

export const keyOf = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()

type Run =
  { fix: FixRun; pull?: undefined } | { pull: PullRun; fix?: undefined }

const ofRun = ({ fix, pull }: Run) =>
  fix ? { fixRunId: fix.id } : { pullRunId: pull.id }

const appInclude = {
  repos: { select: { repo: { select: { private: true } } } },
} satisfies Prisma.AppInclude
type TargetApp = Prisma.AppGetPayload<{ include: typeof appInclude }>

/** Others than the team may see its issues, or what comes of them. */
const isOpen = (app: TargetApp) =>
  app.portalEnabled || app.repos.some(({ repo }) => repo.private !== true)

const liveApp = (db: Db, where: Prisma.AppWhereInput) =>
  db.app.findFirst({
    where: { AND: [where, { archivedAt: null }] },
    include: appInclude,
  })

/** The app that issues about Kaido itself belong to. */
export async function kaidoProblemsApp(db: Db): Promise<string | null> {
  const row = await db.installSettings.findUnique({
    where: { id: SETTINGS_ID },
    select: { kaidoProblemsAppId: true },
  })
  return row?.kaidoProblemsAppId ?? null
}

/**
 * The app the run works for: that of its issue, also for a run on the pull
 * request of a fix, else that of its repository. Null: none uses it any more.
 */
async function appOfRun(db: Db, { fix, pull }: Run): Promise<string | null> {
  const { repoId, prNumber } = fix ?? pull
  const run =
    fix ??
    (await db.fixRun.findFirst({
      where: { repoId, prNumber },
      orderBy: { number: "desc" },
    }))
  if (run) {
    const { appId } = await db.issue.findUniqueOrThrow({
      where: { id: run.issueId },
      select: { appId: true },
    })
    return appId
  }
  return (await appFor(db, repoId))?.id ?? null
}

/**
 * The app that gets the wish for a change in another repository: the run's own
 * if it uses that one too, else the one linked to it first. Where an app of
 * that repository has an open issue for the same already, that one, so that it
 * stays one issue. `slug`: a person says which.
 */
async function appOfChange(
  db: Db,
  run: Run,
  finding: FixerFinding,
  slug?: string,
): Promise<TargetApp | "no_repo" | "several_apps"> {
  const { orgId, repository } = finding
  const repo = await changeableRepo(db, orgId, repository!)
  if (!repo || repo.apps.length === 0) return "no_repo"
  const uses = { orgId, repos: { some: { repoId: repo.id } } }
  if (slug) return (await liveApp(db, { ...uses, slug })) ?? "several_apps"
  const ids = repo.apps.map(({ appId }) => appId)
  const same = (await onConfidential(db, run))
    ? null
    : await sameProblem(db, finding, ids)
  const there = same && (await liveApp(db, { id: same.appId }))
  if (there && (!isOpen(there) || (await readsPublic(db, run)))) return there
  const own = await appOfRun(db, run)
  const id = own && ids.includes(own) ? own : (await appFor(db, repo.id))?.id
  return (id && (await liveApp(db, { id }))) || "no_repo"
}

/** The app it belongs to, or why Kaido cannot tell. */
async function targetApp(
  db: Db,
  run: Run,
  finding: FixerFinding,
): Promise<TargetApp | "no_app" | "no_repo" | "several_apps"> {
  if (finding.repository) return appOfChange(db, run, finding)
  if (finding.target === "kaido") {
    const id = await kaidoProblemsApp(db)
    return (id && (await liveApp(db, { id }))) || "no_app"
  }
  const id = await appOfRun(db, run)
  return (id && (await liveApp(db, { id }))) || "no_app"
}

/** Whether all that its sessions could read is public. Not known: no. */
export async function readsPublic(
  db: Db,
  { fix, pull }: Run,
): Promise<boolean> {
  const repo = await db.repo.findUniqueOrThrow({
    where: { id: (fix ?? pull).repoId },
  })
  if (repo.private !== false) return false
  if (fix) return readsOf(fix.reads).every((read) => read.private === false)
  const extra = await readsForPull(db, pull, repo)
  return extra.ok && extra.reads.every((read) => read.private === false)
}

/**
 * Whether its words could carry something private out: others can see what the
 * app gets, and the session could read what is not known to be public.
 */
const mayTell = async (db: Db, run: Run, app: TargetApp) =>
  isOpen(app) && !(await readsPublic(db, run))

/**
 * Whether Kaido filed the issue as confidential because it may hold something
 * private, and this repository may be public. A person who files one, or takes
 * the mark off, has read it.
 */
export async function privateHere(
  db: Db,
  issueId: string,
  /** Null: not known yet. */
  repo: { private: boolean | null } | null,
): Promise<boolean> {
  if (repo?.private === true) return false
  const rows = await db.fixerFinding.findMany({
    where: { issueId, issue: { confidential: true } },
    include: { fixRun: true, pullRun: true },
  })
  for (const { fixRun, pullRun } of rows) {
    const run: Run = fixRun ? { fix: fixRun } : { pull: pullRun! }
    if (!(await readsPublic(db, run))) return true
  }
  return false
}

const FROM_FIXER = { reports: { some: { channel: "fixer" as const } } }

/** Whether a fixer filed what the issue is about, or a part of it. */
export async function fromFixer(db: Db, issueId: string): Promise<boolean> {
  return (await db.issue.count({ where: { id: issueId, ...FROM_FIXER } })) > 0
}

/** The issues the run works on, where a fixer filed one of them. */
async function onFindings(db: Db, { fix, pull }: Run): Promise<string[]> {
  if (fix) return (await fromFixer(db, fix.issueId)) ? [fix.issueId] : []
  const { repoId, prNumber } = pull
  const runs = await db.fixRun.findMany({
    where: { repoId, prNumber },
    select: { issueId: true },
  })
  const ids = runs.map((run) => run.issueId)
  const filed = await db.issue.count({
    where: { id: { in: ids }, ...FROM_FIXER },
  })
  return filed > 0 ? ids : []
}

/**
 * Whether what a run found while it worked on something a fixer filed goes no
 * further by itself. Only what its fix needs does, and only where all of it
 * began with somebody trusted: what is just met on the way could go on without
 * end. Nor does the very problem the run is there to solve.
 */
async function endsChain(
  db: Db,
  run: Run,
  finding: FixerFinding,
  app: TargetApp,
  /** Its session cannot go on without it. */
  wait: boolean,
): Promise<boolean> {
  const issueIds = await onFindings(db, run)
  if (issueIds.length === 0) return false
  const needed = wait || (finding.repository !== null && !finding.aside)
  if (!needed || !(await runFromTrusted(db, run))) return true
  const same = await sameProblem(db, finding, [app.id])
  return same !== null && issueIds.includes(same.id)
}

/** Whether the run works on what the team keeps to itself. */
export async function onConfidential(
  db: Db,
  { fix, pull }: Run,
): Promise<boolean> {
  if (pull) return confidentialPull(db, pull)
  const where = { id: fix.issueId, confidential: true }
  return (await db.issue.count({ where })) > 0
}

/** When this Kaido began to run: what was merged later is not in it. */
const STARTED = new Date(Date.now() - process.uptime() * 1000)

/** What has become of an issue somebody waits for. */
export type Standing = "waiting" | "merged" | "live" | "closed"

/**
 * Solved is closed as fixed. In Kaido itself a merged fix also has to run,
 * which it does at the earliest after the next start. `merged`: the issue is
 * still open, but only for a step that a person does (`rest.ts`). Who needs no
 * more than the change goes on then; `since` tells who asked for it later, and
 * so for that step.
 */
export async function standingOf(
  db: Db,
  issueId: string,
): Promise<{ issue: Issue; standing: Standing; since?: Date } | null> {
  let issue = await db.issue.findUnique({ where: { id: issueId } })
  const seen = new Set<string>()
  while (issue?.duplicateOfId && !seen.has(issue.id)) {
    seen.add(issue.id)
    issue = await db.issue.findUnique({ where: { id: issue.duplicateOfId } })
  }
  if (!issue) return null
  const runs = overrides.startedAt ?? STARTED
  if (issue.status !== "closed") {
    const since = await byHandSince(db, issue)
    const runsHere =
      since && (runs > since || issue.appId !== (await kaidoProblemsApp(db)))
    return runsHere
      ? { issue, standing: "merged", since }
      : { issue, standing: "waiting" }
  }
  if (issue.closeReason !== "fixed") return { issue, standing: "closed" }
  const merged =
    issue.appId === (await kaidoProblemsApp(db)) &&
    (await db.fixRun.count({
      where: { issueId: issue.id, state: "merged" },
    })) > 0
  return {
    issue,
    standing:
      merged && issue.closedAt && runs <= issue.closedAt ? "waiting" : "live",
  }
}

/**
 * Whether issue `from` waits for issue `to`, by way of the runs for it or of a
 * hold, also one for the pull request of an issue. Of a run only waits for
 * issues count: nobody waits for a run that waits (`wait.ts`).
 */
export async function leadsTo(
  db: Db,
  from: string,
  to: string,
): Promise<boolean> {
  const seen = new Set<string>()
  let next = [from]
  while (next.length > 0) {
    if (next.includes(to)) return true
    for (const id of next) seen.add(id)
    const runs = await db.fixRun.findMany({
      where: { issueId: { in: next }, waitingForIssueId: { not: null } },
      select: { waitingForIssueId: true },
    })
    const held = await heldFor(db, { id: { in: next } })
    const pulls = await Promise.all(
      held.flatMap(({ by }) =>
        by.waitsForPull && by.waitsForRepoId && !by.pullEnded
          ? fixedBy(db, { repoId: by.waitsForRepoId, number: by.waitsForPull })
          : [],
      ),
    )
    const found = await Promise.all(
      [
        ...runs.map((run) => run.waitingForIssueId!),
        ...held.flatMap(({ by }) => by.waitsForId ?? []),
        ...pulls.flat(),
      ].map((id) => standingOf(db, id)),
    )
    next = found.flatMap((row) =>
      row && !seen.has(row.issue.id) ? [row.issue.id] : [],
    )
  }
  return false
}

/** It is the issue's own pull request, or that of one that waits for the issue. */
export async function pullLeadsTo(
  db: Db,
  pull: { repoId: string; number: number },
  issueId: string,
): Promise<boolean> {
  for (const id of await fixedBy(db, pull)) {
    if (await leadsTo(db, id, issueId)) return true
  }
  return false
}

/** The issue the same problem is under already, while that is not solved. */
export async function sameProblem(
  db: Db,
  finding: FixerFinding,
  /** Of these apps. */
  appIds: string[],
): Promise<Issue | null> {
  const rows = await db.fixerFinding.findMany({
    where: {
      key: finding.key,
      id: { not: finding.id },
      issue: { appId: { in: appIds } },
    },
    orderBy: { createdAt: "desc" },
    take: 10,
  })
  for (const { issueId } of rows) {
    const found = issueId && (await standingOf(db, issueId))
    if (
      found &&
      // It is open, also where only a step by hand is left.
      (found.standing === "waiting" || found.standing === "merged") &&
      appIds.includes(found.issue.appId) &&
      !found.issue.appUndecided
    ) {
      return found.issue
    }
  }
  return null
}

async function runName(db: Db, { fix, pull }: Run): Promise<string> {
  if (fix) return FINDING.fixRun(fix.number)
  const repo = await db.repo.findUniqueOrThrow({
    where: { id: pull.repoId },
    select: { fullName: true },
  })
  return FINDING.pullRun(repo.fullName, pull.prNumber)
}

/** What its report says. */
export const reportText = ({
  title,
  body,
}: Pick<FixerFinding, "title" | "body">) => `${title}\n\n${body}`

/** Files it, or adds it to the issue it is under. */
async function file(
  db: Db,
  run: Run,
  finding: FixerFinding,
  app: TargetApp,
  now: Date,
  /** An admin who has read it. */
  by?: { id: string; name: string },
): Promise<Result<{ issue: Issue }>> {
  // Its words may tell of the issue it was met on, or of what is private.
  const confidential =
    (await onConfidential(db, run)) || (!by && (await mayTell(db, run, app)))
  const found = await sameProblem(db, finding, [app.id])
  const same = confidential && !found?.confidential ? null : found
  // A repository's name stays inside its own organization.
  const name =
    run.pull && app.orgId !== finding.orgId
      ? FINDING.pullRun("", run.pull.prNumber)
      : await runName(db, run)
  const filed = await ingestReport(db, {
    appId: app.id,
    channel: "fixer",
    text: reportText(finding),
    reporter: { externalId: FIXER_REPORTER },
    issueNumber: same?.number,
    confidential,
    filedBy: FINDING.created(name, by?.name),
    // A pass that stopped half-way files it once all the same.
    sendKey: sendKeys.filed(finding.id),
    now,
  })
  if (!filed.ok) return filed
  const issue = filed.issue!
  if (by) {
    await db.report.updateMany({
      where: {
        issueId: issue.id,
        channel: "fixer",
        sendKeyHash: hashToken(sendKeys.filed(finding.id)),
      },
      data: { adminId: by.id },
    })
  }
  await db.fixerFinding.update({
    where: { id: finding.id },
    data: { issueId: issue.id, held: null },
  })
  if (filed.outcome === "merged" || filed.outcome === "reply") {
    await db.activityEntry.create({
      data: {
        issueId: issue.id,
        type: "status",
        body: FINDING.again(name),
        createdAt: now,
      },
    })
  }
  if (run.fix && run.fix.issueId !== issue.id) {
    await db.activityEntry.create({
      data: {
        issueId: run.fix.issueId,
        type: "fix_run",
        fixRunId: run.fix.id,
        body: FINDING.told(await nameOf(db, issue, finding.orgId), name),
        createdAt: now,
      },
    })
  }
  return ok({ issue })
}

/** An issue's number, and its organization where that is not `orgId`. */
export async function nameOf(
  db: Db,
  issue: Pick<Issue, "number" | "orgId">,
  orgId: string,
) {
  if (issue.orgId === orgId) return { number: issue.number, organization: null }
  const { slug } = await db.organization.findUniqueOrThrow({
    where: { id: issue.orgId },
    select: { slug: true },
  })
  return { number: issue.number, organization: slug }
}

/**
 * A change that was asked for has another interface now. Its report gets the new
 * words, so that a fix that starts later has them, and a session at work is told
 * (`changed.ts`). What may not be filed now is not passed on either, nor to an
 * issue that is solved, or to a text that a person wrote anew.
 */
async function passOn(
  db: Db,
  run: Run,
  finding: FixerFinding,
  now: Date,
): Promise<FixerFinding> {
  const issue = await db.issue.findUniqueOrThrow({
    where: { id: finding.issueId! },
  })
  const app = await liveApp(db, { id: issue.appId })
  if (
    !app ||
    issue.status === "closed" ||
    // Nor what a person who approved a fix there has not read.
    (await mayTell(db, run, app)) ||
    (!issue.confidential && (await onConfidential(db, run)))
  ) {
    return finding
  }
  const { count } = await db.report.updateMany({
    where: {
      issueId: issue.id,
      channel: "fixer",
      sendKeyHash: hashToken(sendKeys.filed(finding.id)),
    },
    // An admin who filed it read other words.
    data: { text: reportText(finding), adminId: null },
  })
  if (count === 0) return finding
  await db.activityEntry.create({
    data: {
      issueId: issue.id,
      type: "status",
      body: FINDING.changed(await runName(db, run)),
      createdAt: now,
    },
  })
  return db.fixerFinding.update({
    where: { id: finding.id },
    // The clock of what is sent to a session, not of the pass.
    data: { changedAt: new Date() },
  })
}

/** Files one, or leaves it on the run and says why. */
async function settleOne(
  db: Db,
  run: Run,
  finding: FixerFinding,
  { wait, unsure }: Pick<Told, "wait" | "unsure">,
  now: Date,
): Promise<FixerFinding> {
  const app = await targetApp(db, run, finding)
  // Not known who could see it there: a person reads it all the same.
  const asks =
    unsure &&
    finding.repository !== null &&
    (typeof app === "string" || (await mayTell(db, run, app)))
  const held: FindingHold | null = asks
    ? "private"
    : typeof app === "string"
      ? app
      : (await endsChain(db, run, finding, app, wait))
        ? "chain"
        : null
  if (held === null && typeof app !== "string") {
    if ((await file(db, run, finding, app, now)).ok) {
      return db.fixerFinding.findUniqueOrThrow({ where: { id: finding.id } })
    }
  }
  return db.fixerFinding.update({
    where: { id: finding.id },
    data: { held: held ?? "refused" },
  })
}

export type Kept = {
  finding: FixerFinding
  /** Not told of before in this run. */
  fresh: boolean
  wait: boolean
}

/** The repository a change is asked for, unless it is the run's own. */
async function otherRepo(db: Db, { fix, pull }: Run, name: string | null) {
  if (!name) return null
  const { fullName } = await db.repo.findUniqueOrThrow({
    where: { id: (fix ?? pull).repoId },
    select: { fullName: true },
  })
  return sameRepo(fullName, name) ? null : name
}

/**
 * Keeps what a session told of when its turn ended, and files what may be. The
 * same message is read again while a run waits for the forge, so a problem the
 * run told of before is no news. A failure here never stops the run.
 */
export async function keepFindings(
  db: Db,
  run: Run,
  told: Told[],
  now: Date,
): Promise<Kept[]> {
  const kept: Kept[] = []
  for (const { target, title, body, wait, ...asked } of told) {
    try {
      const where = ofRun(run)
      const repository = await otherRepo(db, run, asked.repository)
      // The same words about another repository ask for something else.
      const key = [repository?.toLowerCase(), keyOf(title)]
        .filter(Boolean)
        .join(" ")
      let finding = await db.fixerFinding.findFirst({
        where: { ...where, key },
      })
      const fresh = finding === null
      // Only with an interface: "as said before" would take the first one away.
      const changed =
        finding !== null &&
        repository !== null &&
        !asked.aside &&
        INTERFACE_LINE.test(body) &&
        body !== finding.body
      if (!finding) {
        if ((await db.fixerFinding.count({ where })) >= FINDINGS_MAX) continue
        finding = await db.fixerFinding.create({
          data: {
            ...where,
            orgId: (run.fix ?? run.pull).orgId,
            target,
            repository,
            // In its own repository it is a problem like any other.
            aside: repository !== null && asked.aside === true,
            title,
            body,
            wait,
            package: asked.package,
            key,
            createdAt: now,
          },
        })
      } else if (
        (asked.package && asked.package !== finding.package) ||
        (finding.aside && !asked.aside) ||
        changed
      ) {
        // Named or needed only now, or put right.
        finding = await db.fixerFinding.update({
          where: { id: finding.id },
          data: {
            package: asked.package ?? finding.package,
            aside: finding.aside && asked.aside === true,
            ...(changed ? { body } : {}),
          },
        })
        if (changed && finding.issueId) {
          finding = await passOn(db, run, finding, now)
        }
      }
      // One that was only met on the way may be needed by now, fixing may be on
      // by now where it was off, and its session may be sure by now.
      if (
        !finding.issueId &&
        (!finding.held ||
          ["chain", "no_repo", "private"].includes(finding.held))
      ) {
        const { unsure } = asked
        finding = await settleOne(db, run, finding, { wait, unsure }, now)
      }
      kept.push({ finding, fresh, wait })
    } catch (error) {
      console.error(
        "[fix] a finding was not kept",
        error instanceof Error ? error.name : "error",
      )
    }
  }
  return kept
}

/** For the run's timeline: what is new. */
export async function toldLine(db: Db, kept: Kept[]): Promise<string | null> {
  const lines: string[] = []
  for (const { finding, fresh } of kept) {
    if (!fresh) continue
    const issue =
      finding.issueId &&
      (await db.issue.findUnique({ where: { id: finding.issueId } }))
    const title = finding.repository
      ? (finding.aside ? FINDING.elsewhere : FINDING.change)(
          finding.repository,
          finding.title,
        )
      : finding.title
    lines.push(
      issue
        ? `${FINDING.filedAs(await nameOf(db, issue, finding.orgId))}: ${title}`
        : title,
    )
  }
  return lines.join(". ") || null
}

/**
 * The issue the run is to wait for, noted as waited for, or null: it does not
 * ask to, may not again, or there is nothing to wait for.
 */
export async function issueToWaitFor(
  db: Db,
  run: Run,
  kept: Kept[],
  now: Date,
): Promise<{ issue: Issue; package: string | null } | null> {
  // Every run on a pull request counts: a new one goes on where one stopped.
  const filed = await db.fixerFinding.findMany({
    where: {
      waitedAt: { not: null },
      ...(run.fix
        ? { fixRunId: run.fix.id }
        : {
            pullRun: { repoId: run.pull.repoId, prNumber: run.pull.prNumber },
          }),
    },
    select: { issueId: true },
  })
  const before = [
    ...filed.map((row) => row.issueId),
    ...(run.fix?.waitedForIssues ?? []),
  ]
  if (before.length >= MAX_ISSUE_WAITS) return null
  for (const { finding, wait } of kept) {
    if (!wait || !finding.issueId) continue
    const found = await standingOf(db, finding.issueId)
    if (
      !found ||
      // One that is merged by now ends the wait at once, which tells it so.
      !["waiting", "merged"].includes(found.standing) ||
      before.includes(finding.issueId) ||
      before.includes(found.issue.id) ||
      // Its own issue, or one that waits for it: that would never end.
      (run.fix && (await leadsTo(db, found.issue.id, run.fix.issueId)))
    ) {
      continue
    }
    await db.fixerFinding.update({
      where: { id: finding.id },
      data: { waitedAt: now },
    })
    return { issue: found.issue, package: finding.package }
  }
  return null
}

/** A person has read it and files it all the same. */
export async function fileFinding(
  db: Db,
  input: {
    orgId: string
    findingId: string
    enableRepoId?: string
    /** Its slug in the organization. Left out: the app it belongs to. */
    app?: string
    by: string
    byId: string
    now: Date
  },
): Promise<Result<{ number: number; organization: string }>> {
  const row = await db.fixerFinding.findFirst({
    where: { id: input.findingId, orgId: input.orgId },
    include: { fixRun: true, pullRun: true },
  })
  if (!row) return fail("NOT_FOUND", FINDING.noFinding)
  const { fixRun, pullRun, ...finding } = row
  if (finding.issueId) return fail("CONFLICT", FINDING.filedAlready)
  if (input.enableRepoId) {
    const target =
      finding.repository &&
      (await changeTarget(db, input.orgId, finding.repository))
    if (!target || target.repo?.id !== input.enableRepoId)
      return fail("CONFLICT", FINDING.held.no_repo)
    const enabled = await enableFixing(db, input.orgId, input.enableRepoId)
    if (!enabled.ok) return enabled
  }
  const run: Run = fixRun ? { fix: fixRun } : { pull: pullRun! }
  const app = !input.app
    ? await targetApp(db, run, finding)
    : finding.repository
      ? await appOfChange(db, run, finding, input.app)
      : await liveApp(db, { orgId: input.orgId, slug: input.app })
  if (app === "no_repo") return fail("CONFLICT", FINDING.held.no_repo)
  if (app === "several_apps" && finding.held === "no_repo") {
    // Set up since: the screen now offers the apps.
    await db.fixerFinding.update({
      where: { id: finding.id },
      data: { held: app },
    })
  }
  if (!app || typeof app === "string") {
    return fail("INVALID", FINDING.chooseApp, { field: "app" })
  }
  const filed = await file(db, run, finding, app, input.now, {
    id: input.byId,
    name: input.by,
  })
  if (!filed.ok) return filed
  const org = await db.organization.findUniqueOrThrow({
    where: { id: app.orgId },
    select: { slug: true },
  })
  return ok({ number: filed.issue.number, organization: org.slug })
}

const viewInclude = {
  issue: {
    select: {
      id: true,
      number: true,
      status: true,
      orgId: true,
      org: { select: { slug: true } },
    },
  },
  fixRun: {
    select: { id: true, number: true, issue: { select: { number: true } } },
  },
  pullRun: {
    select: {
      id: true,
      prNumber: true,
      repo: { select: { fullName: true } },
    },
  },
} satisfies Prisma.FixerFindingInclude

/** Findings as the screens and agents see them. */
export async function findingViews(
  db: Db,
  where: Prisma.FixerFindingWhereInput,
) {
  const rows = await db.fixerFinding.findMany({
    where,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: viewInclude,
    take: 50,
  })
  const statusOf = await oldStatus(
    db,
    rows.flatMap((row) => row.issue?.id ?? []),
  )
  return Promise.all(
    rows.map(async (row) => {
      const target =
        (row.held === "no_repo" || row.held === "private") && row.repository
          ? await changeTarget(db, row.orgId, row.repository)
          : null
      return {
        ...(target
          ? {
              reason: target.reason,
              enableRepoId:
                target.repo && !target.repo.fixingEnabled
                  ? target.repo.id
                  : null,
            }
          : {}),
        id: row.id,
        about: row.target,
        repository: row.repository,
        aside: row.aside,
        title: row.title,
        text: row.body,
        held: row.issue ? null : row.held,
        dropped: !row.issue && row.droppedAt !== null,
        issue: row.issue && {
          number: row.issue.number,
          status: statusOf(row.issue),
          organization:
            row.issue.orgId === row.orgId ? null : row.issue.org.slug,
        },
        run: row.fixRun
          ? {
              kind: "fix" as "fix" | "pull",
              id: row.fixRun.id,
              name: FINDING.fixRun(row.fixRun.number),
              issueNumber: row.fixRun.issue.number as number | null,
            }
          : {
              kind: "pull" as "fix" | "pull",
              id: row.pullRun!.id,
              name: FINDING.pullRun(
                row.pullRun!.repo.fullName,
                row.pullRun!.prNumber,
              ),
              issueNumber: null,
            },
        createdAt: row.createdAt.toISOString(),
      }
    }),
  )
}
