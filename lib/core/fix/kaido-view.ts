import { fail, ok, type Result } from "@kaperkunde/next-kit"

import { PULL_BUSY } from "@/lib/core/pulls/store"
import { TRIAGE_ACTIVE } from "@/lib/core/review/session-queue"
import { quoteUntrusted } from "@/lib/core/security/quote"
import { issueStates } from "@/lib/core/state/read"
import type { StateName } from "@/lib/core/state/types"
import { trustedReports } from "@/lib/core/trust/evaluate"
import type { Db } from "@/lib/db"
import type { FixRun, Issue, Prisma, Repo } from "@/lib/generated/prisma/client"

import { namesPrivate } from "./companion"
import { confidentialPull } from "./confidential"
import { oneLine } from "./cut"
import { fixerById, fixerIdOf, fixerRows, INSTALL } from "./fixer"
import { fromTrusted } from "./origin"
import { scrub } from "./scrub"
import { FINAL_STATES } from "./states"

/**
 * What the session of a fix run may see of Kaido: only its own organization,
 * and never a confidential issue but the one it works on. No reporter is named.
 * Two rules of its task hold here too:
 *
 * - A run for a trusted request reads no words of the public.
 * - What a session reads can end up in what it pushes, and a report can steer
 *   it there. So where others may read the repository and somebody who is not
 *   trusted has a word in its issue, or where its provider gets nothing private,
 *   another issue comes with its title and public summary alone.
 */

const PAGE_SIZE = 25
const REPORTS_MAX = 20
const REPORT_MAX = 4000
const COMMENTS_MAX = 20
const RUNS_MAX = 10
const SESSIONS_MAX = 10
/** The provider is asked about all at once, each with a few calls. */
const POLL_MS = 30_000

type View = {
  db: Db
  run: FixRun
  repo: Repo
  /** It may read what people who are not trusted wrote. */
  strangers: boolean
  /** It may read what was written out of sight, also about other issues. */
  inner: boolean
}

export async function viewOf(db: Db, run: FixRun): Promise<View> {
  const repo = await db.repo.findUniqueOrThrow({ where: { id: run.repoId } })
  const verdict =
    run.verdictId &&
    (await db.verdict.findUnique({
      where: { id: run.verdictId },
      select: { trustedName: true },
    }))
  const at = (await fixerRows(db)).find((row) => row.id === fixerIdOf(run))
  return {
    db,
    run,
    repo,
    strangers:
      run.trustedPerson === null && !(verdict && verdict.trustedName !== null),
    inner:
      at?.privateRepos === true &&
      (repo.private === true || (await fromTrusted(db, run.issueId))),
  }
}

/** Every issue it may know of. */
const visible = ({ run }: View): Prisma.IssueWhereInput => ({
  orgId: run.orgId,
  OR: [{ confidential: false }, { id: run.issueId }],
})

const quoted = (text: string, label: string, maxLength: number) =>
  quoteUntrusted(scrub(text), { label, maxLength })

/** The title and the summary were written from the reports. */
const mayTellOf = async (
  { db, strangers }: View,
  issue: Pick<Issue, "id">,
): Promise<boolean> => strangers || (await fromTrusted(db, issue.id))

const titleOf = (issue: Pick<Issue, "title" | "number">, tell: boolean) =>
  tell && issue.title
    ? quoted(oneLine(issue.title, 200), `title ${issue.number}`, 300)
    : null

/** The repository's name, unless the name itself must not get out. */
const repoName = (
  view: View,
  repo: Pick<Repo, "id" | "fullName" | "private">,
) =>
  repo.id === view.repo.id ||
  repo.private === false ||
  view.repo.private === true
    ? repo.fullName
    : "another repository"

async function findIssue(view: View, number: number) {
  const { db, run } = view
  const issue = await db.issue.findUnique({
    where: { orgId_number: { orgId: run.orgId, number } },
    include: {
      app: { select: { slug: true } },
      duplicateOf: { select: { number: true } },
    },
  })
  if (!issue) return fail("NOT_FOUND", `There is no issue ${number}.`)
  if (issue.confidential && issue.id !== run.issueId) {
    return fail(
      "FORBIDDEN",
      `Issue ${number} is confidential: only the session that works on it may read it. Go on without.`,
    )
  }
  return ok({ issue })
}

export async function readIssue(
  view: View,
  number: number,
): Promise<Result<{ data: object }>> {
  const found = await findIssue(view, number)
  if (!found.ok) return found
  const { issue } = found
  const { db, run, repo, strangers } = view
  const inner = view.inner || issue.id === run.issueId
  const tell = await mayTellOf(view, issue)
  const [trusted, all, comments, runs, verdict, states] = await Promise.all([
    trustedReports(db, issue),
    db.report.findMany({
      where: { issueId: issue.id },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        kind: true,
        channel: true,
        text: true,
        createdAt: true,
      },
    }),
    inner
      ? db.activityEntry.findMany({
          where: { issueId: issue.id, type: "fixer_comment" },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: COMMENTS_MAX,
          select: { body: true, createdAt: true },
        })
      : [],
    db.fixRun.findMany({
      where: { issueId: issue.id },
      orderBy: { number: "desc" },
      take: RUNS_MAX,
      include: { repo: true },
    }),
    db.verdict.findFirst({
      where: { issueId: issue.id, state: { not: "replaced" } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { kind: true, reasoning: true, createdAt: true },
    }),
    issueStates(db, run.orgId, { id: issue.id }),
  ])
  // The words as they were checked: somebody may have edited them since.
  const checked = new Map(trusted.map((row) => [row.reportId, row.text]))
  const readable = inner
    ? all.filter((report) => strangers || checked.has(report.id))
    : []
  // The first is what it is about, and the newest how it stands.
  const reports =
    readable.length > REPORTS_MAX
      ? [readable[0]!, ...readable.slice(1 - REPORTS_MAX)]
      : readable
  // Triage may have read the name of a private repository.
  const reasoning =
    inner &&
    tell &&
    verdict?.reasoning &&
    !(await namesPrivate(db, run, verdict.reasoning))
      ? quoted(verdict.reasoning, "triage", REPORT_MAX)
      : null
  const missing = all.length - reports.length
  return ok({
    data: {
      number: issue.number,
      yours: issue.id === run.issueId,
      ...(issue.confidential ? { confidential: true } : {}),
      state: states.get(issue.id)?.state ?? null,
      closeReason: issue.closeReason,
      duplicateOf: issue.duplicateOf?.number ?? null,
      app: issue.appUndecided ? null : issue.app.slug,
      kind: issue.kind,
      severity: issue.severity,
      createdAt: issue.createdAt.toISOString(),
      title: titleOf(issue, tell),
      summary:
        tell && issue.publicSummary
          ? quoted(issue.publicSummary, "summary", REPORT_MAX)
          : null,
      verdict: verdict && {
        kind: verdict.kind,
        at: verdict.createdAt.toISOString(),
        reasoning,
      },
      reports: reports.map((report, index) => ({
        kind: report.kind,
        channel: report.channel,
        trusted: checked.has(report.id),
        at: report.createdAt.toISOString(),
        text: quoted(
          strangers ? report.text : checked.get(report.id)!,
          `report ${index + 1}`,
          REPORT_MAX,
        ),
      })),
      comments: comments.reverse().map(({ body, createdAt }, index) => ({
        at: createdAt.toISOString(),
        text: quoted(body, `team comment ${index + 1}`, REPORT_MAX),
      })),
      fixRuns: runs.map((one) => ({
        number: one.number,
        state: one.state,
        repository: repoName(view, one.repo),
        pullRequest: one.prNumber,
        branch:
          one.branch && one.repoId === repo.id
            ? quoted(one.branch, "branch", 300)
            : null,
        createdAt: one.createdAt.toISOString(),
        finishedAt: one.finishedAt?.toISOString() ?? null,
      })),
      ...(missing > 0 || !inner || !tell
        ? {
            leftOut: [
              missing > 0 ? `${missing} of ${all.length} reports.` : null,
              !inner
                ? "What was written out of sight, as others may read what you push, or your provider gets nothing private."
                : null,
              !strangers
                ? "What people who are not trusted wrote, and what was written from it, as your task is a trusted request."
                : null,
            ]
              .filter(Boolean)
              .join(" "),
          }
        : {}),
    },
  })
}

export async function readIssues(
  view: View,
  asked: { search?: string; state?: StateName; app?: string; page: number },
): Promise<object> {
  const { db, run } = view
  const { search, state, app, page } = asked
  const closed = state === "done"
  const and: Prisma.IssueWhereInput[] = [visible(view)]
  // A search is for what was there before, too.
  if (state || !search) {
    and.push({ status: closed ? "closed" : { not: "closed" } })
  }
  if (app) and.push({ app: { slug: app }, appUndecided: false })
  if (search) {
    const number = /^#?(\d{1,9})$/.exec(search)?.[1]
    const contains = { contains: search, mode: "insensitive" as const }
    and.push({
      OR: [
        ...(number ? [{ number: Number(number) }] : []),
        { title: contains },
        { publicSummary: contains },
        // A hit tells what stands there, so only where it may be read.
        ...(view.inner && view.strangers
          ? [{ reports: { some: { text: contains } } }]
          : []),
      ],
    })
  }
  if (state && !closed) {
    const states = await issueStates(db, run.orgId, { AND: and })
    and.push({
      id: {
        in: [...states]
          .filter(([, one]) => one.state === state)
          .map(([id]) => id),
      },
    })
  }
  const where = { AND: and }
  const [matching, rows] = await Promise.all([
    db.issue.count({ where }),
    db.issue.findMany({
      where,
      orderBy: { number: "desc" },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: { app: { select: { slug: true } } },
    }),
  ])
  const states = await issueStates(db, run.orgId, {
    id: { in: rows.map((row) => row.id) },
  })
  const issues = []
  for (const row of rows) {
    issues.push({
      number: row.number,
      state: states.get(row.id)?.state ?? null,
      closeReason: row.closeReason,
      app: row.appUndecided ? null : row.app.slug,
      kind: row.kind,
      severity: row.severity,
      createdAt: row.createdAt.toISOString(),
      title: titleOf(row, await mayTellOf(view, row)),
    })
  }
  return {
    issues,
    matching,
    page,
    pages: Math.max(1, Math.ceil(matching / PAGE_SIZE)),
    ...(view.strangers
      ? {}
      : {
          leftOut:
            "Titles written from what people who are not trusted said, as your task is a trusted request.",
        }),
  }
}

/** Their text alone: what an admin switched on beside them is a setting. */
export async function readRules({ db, run }: View): Promise<object> {
  const { org, app, appUndecided } = await db.issue.findUniqueOrThrow({
    where: { id: run.issueId },
    select: {
      appUndecided: true,
      org: { select: { rules: true } },
      app: { select: { slug: true, rules: true } },
    },
  })
  return {
    organization: scrub(org.rules),
    app: appUndecided ? null : { slug: app.slug, rules: scrub(app.rules) },
  }
}

type Session = {
  work: "fix" | "pull_request" | "triage"
  issue: number | null
  repository: string
  pullRequest: number | null
  /** Where Kaido has the work. */
  state: string
  sessionId: string
  createdAt: Date
}

/**
 * How the sessions stand that Kaido runs for this organization at the run's own
 * provider, as the provider says it now. The account there may have others, of
 * its owner or another organization: those are never looked for.
 */
export async function readSessions(
  view: View,
  number: number | null,
): Promise<Result<{ data: object }>> {
  const { db, run } = view
  let issueId: string | null = null
  if (number !== null) {
    const found = await findIssue(view, number)
    if (!found.ok) return found
    issueId = found.issue.id
  }
  const fixerId = fixerIdOf(run)
  const here = {
    orgId: run.orgId,
    sessionId: { not: null },
    // Null is the one from the environment.
    ...(fixerId === INSTALL
      ? { OR: [{ fixerId: null }, { fixerId }] }
      : { fixerId }),
  }
  const newest = {
    orderBy: { createdAt: "desc" as const },
    // One more than is shown, to say that there are more.
    take: SESSIONS_MAX + 1,
  }
  const issue = { select: { number: true } }
  const ofIssue =
    issueId &&
    (await db.fixRun.findMany({
      where: { issueId, prNumber: { not: null } },
      select: { repoId: true, prNumber: true },
      distinct: ["repoId", "prNumber"],
    }))
  const [fixes, triage, pulls] = await Promise.all([
    db.fixRun.findMany({
      where: {
        ...here,
        ...(issueId
          ? { issueId }
          : { issue: visible(view), state: { notIn: FINAL_STATES } }),
      },
      ...newest,
      include: { issue, repo: true },
    }),
    db.triageSession.findMany({
      where: {
        ...here,
        ...(issueId
          ? { issueId }
          : { issue: visible(view), state: { in: TRIAGE_ACTIVE } }),
      },
      ...newest,
      include: { issue, repo: true },
    }),
    db.pullRun.findMany({
      where: {
        AND: [
          here,
          // Those on the pull requests of its fixes.
          ofIssue
            ? {
                OR: ofIssue.map(({ repoId, prNumber }) => ({
                  repoId,
                  prNumber: prNumber!,
                })),
              }
            : { state: { in: PULL_BUSY } },
        ],
      },
      ...newest,
      include: { repo: true },
    }),
  ])
  const open: typeof pulls = []
  for (const pull of pulls) {
    if (issueId || !(await confidentialPull(db, pull))) open.push(pull)
  }
  const of = (row: {
    repo: Repo
    state: string
    sessionId: string | null
    createdAt: Date
  }) => ({
    repository: repoName(view, row.repo),
    state: row.state,
    sessionId: row.sessionId!,
    createdAt: row.createdAt,
  })
  const all: Session[] = [
    ...fixes.map((row) => ({
      ...of(row),
      work: "fix" as const,
      issue: row.issue.number,
      pullRequest: row.prNumber,
    })),
    ...triage.map((row) => ({
      ...of(row),
      work: "triage" as const,
      issue: row.issue.number,
      pullRequest: null,
    })),
    ...open.map((row) => ({
      ...of(row),
      work: "pull_request" as const,
      issue: null,
      pullRequest: row.prNumber,
    })),
  ].sort((a, b) => +b.createdAt - +a.createdAt)
  const fixer = await fixerById(db, fixerId)
  const sessions = await Promise.all(
    all.slice(0, SESSIONS_MAX).map(async ({ sessionId, createdAt, ...row }) => {
      const now = await inTime(fixer.poll(sessionId))
      return {
        ...row,
        yours: sessionId === run.sessionId,
        createdAt: createdAt.toISOString(),
        // What it says itself stays out: it may be about something private.
        session: !now?.ok
          ? { state: now?.code === "NOT_FOUND" ? "gone" : "no answer" }
          : {
              state: now.state,
              ...(now.blockedOn ? { blockedOn: now.blockedOn } : {}),
              ...(now.limited || now.limitedUntil
                ? { outOfUsage: now.limitedUntil ?? true }
                : {}),
            },
      }
    }),
  )
  return ok({
    data: {
      sessions,
      ...(all.length > SESSIONS_MAX
        ? { leftOut: `Only the newest ${SESSIONS_MAX} are here.` }
        : {}),
    },
  })
}

/** Null: it took too long. The session that asks waits for the answer. */
async function inTime<T>(asked: Promise<T>): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), POLL_MS)
  })
  try {
    return await Promise.race([asked, late])
  } finally {
    clearTimeout(timer)
  }
}
