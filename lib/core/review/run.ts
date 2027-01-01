import type { LlmConfig } from "@kaperkunde/ai"
import { isPaired } from "@/lib/core/fix/paired"
import { movesFor } from "@/lib/core/issues/move"
import { saidBefore } from "@/lib/core/chat/messages"
import { modelFor } from "@kaperkunde/ai"
import { fail, ok, type Result } from "@kaperkunde/next-kit"
import { jsonSchema, stepCountIs, tool, type ModelMessage } from "ai"

import type { Decider } from "@/lib/core/contracts/seams"
import type { Decision, VerdictInput } from "@/lib/core/contracts/verdict"
import { changeAskedOf } from "@/lib/core/fix/companion"
import type { DeliveryChoice } from "@/lib/core/fix/delivery"
import { standingOf } from "@/lib/core/fix/findings"
import { scrub } from "@/lib/core/fix/scrub"
import { syncIssueToForge } from "@/lib/core/forge"
import {
  mayBeShown,
  namingPrivate,
  readOptions,
  refreshRepos,
  readsOf,
  sameRepo,
} from "@/lib/core/repos/reads"
import { carriedTrust } from "@/lib/core/fix/origin"
import { fromLines } from "@/lib/core/trust/describe"
import { onlyTrustedWords, trustedReports } from "@/lib/core/trust/evaluate"
import { issueTitle, shortRepo } from "@/lib/core/issues/labels"
import { endHold } from "@/lib/core/issues/hold"
import { withIssueLock } from "@/lib/core/issues/lock"
import { ModelError, safeWords } from "@/lib/core/model/failure"
import { atOnce } from "@/lib/core/model/state"
import type { Db, DbTx } from "@/lib/db"
import type {
  Issue,
  Organization,
  ReviewRun,
  ReviewTrigger,
  Verdict,
} from "@/lib/generated/prisma/client"
import { removalStrings } from "@/lib/strings/admin"
import { FINDING } from "@/lib/strings/findings"
import { forgeErrors } from "@/lib/strings/forge"
import { PCP } from "@/lib/strings/pcp"
import { READS } from "@/lib/strings/reads"
import { UNANSWERED } from "@/lib/strings/review"
import { STATE_ERRORS } from "@/lib/strings/state"

import { aliveRuns, endDeadRuns, whileAlive } from "./alive"
import {
  readAnswer,
  VERDICT_TOOL,
  verdictToolSchema,
  type Answer,
} from "./answer"
import { applyDecision, duplicateTarget, fixReposToReview } from "./execute"
import { holdTarget } from "./hold"
import { cannotReopen } from "./reopen"
import { llmConfig, reviewRunner, type ReviewModel } from "./llm"
import {
  instructionsMessage,
  issueMessage,
  otherRepositories,
  reviewerBrief,
  reviewMessages,
  rulesMessage,
  type PromptCandidate,
  type PromptLimits,
  type PromptNamed,
} from "./prompt"
import { namedPulls, type NamedPull } from "./pulls-named"
import { isBeingReviewed, issuesInHand } from "./progress"
import {
  placeIssues,
  queueSessions,
  triageOff,
  wakeQueues,
} from "./session-queue"
import { issuesAnswered, issuesFreed, issuesToReview } from "./select"
import { LOOKUPS_MAX, toolLookup, type ToolLookup } from "./tools"
import { modelAway, readable, sessionMayRead } from "./who-reads"

const CANDIDATES = 8
/** The app's own come first, so those are never the ones left out. */
const READS_OFFERED = 50
/** Room for the verdict and for a model that thinks within the same limit. */
const MAX_OUTPUT_TOKENS = 16_000
const RECENT_MS = 30 * 24 * 60 * 60 * 1000
const FAILURES_IN_A_ROW = 3

/** With how and when it was closed, to judge whether it is done. */
const ONLY_BY_HAND = "merged, with only a step for a person left"

/** `standingOf` also knows whether a fix of Kaido itself runs here yet. */
const openStatus = async (
  db: Db,
  { id, status }: Pick<Issue, "id" | "status">,
): Promise<string> =>
  status !== "closed" && (await standingOf(db, id))?.standing === "merged"
    ? `${status} (${ONLY_BY_HAND})`
    : status

const statusOf = async (
  db: Db,
  row: Pick<Issue, "id" | "status" | "closeReason" | "closedAt">,
): Promise<string> =>
  row.status === "closed" && row.closeReason
    ? `closed as ${row.closeReason}${row.closedAt ? ` on ${row.closedAt.toISOString().slice(0, 10)}` : ""}`
    : openStatus(db, row)

async function candidates(
  db: Db,
  issue: {
    id: string
    appId: string
    maybeDuplicateOfId: string | null
    confidential: boolean
  },
  now: Date,
): Promise<PromptCandidate[]> {
  const since = new Date(now.getTime() - RECENT_MS)
  const near = await db.$queryRaw<{ id: string; similarity: number }[]>`
    SELECT o."id", 1 - (o."embedding" <=> s."embedding") AS "similarity"
    FROM "Issue" o JOIN "Issue" s ON s."id" = ${issue.id}
    WHERE o."appId" = s."appId" AND o."id" <> s."id"
      AND o."duplicateOfId" IS NULL
      AND NOT o."appUndecided"
      AND (NOT o."confidential" OR s."confidential")
      AND o."embedding" IS NOT NULL AND s."embedding" IS NOT NULL
      AND o."embeddingModel" = s."embeddingModel"
      AND (o."status" <> 'closed' OR o."closedAt" > ${since})
    ORDER BY o."embedding" <=> s."embedding"
    LIMIT ${CANDIDATES}::integer`
  const similarity = new Map(near.map((row) => [row.id, row.similarity]))
  // Without vectors, the latest open ones.
  const fallback =
    near.length > 0
      ? []
      : await db.issue.findMany({
          where: {
            appId: issue.appId,
            appUndecided: false,
            ...(issue.confidential ? {} : { confidential: false }),
            id: { not: issue.id },
            duplicateOfId: null,
            status: { not: "closed" },
          },
          orderBy: { lastReportAt: "desc" },
          take: CANDIDATES,
          select: { id: true },
        })
  const ids = [
    ...new Set([
      ...(issue.maybeDuplicateOfId ? [issue.maybeDuplicateOfId] : []),
      ...near.map((row) => row.id),
      ...fallback.map((row) => row.id),
    ]),
  ]
  if (ids.length === 0) return []
  const rows = await db.issue.findMany({
    where: {
      id: { in: ids },
      // Flagged as maybe the same before it was made confidential.
      ...(issue.confidential ? {} : { confidential: false }),
    },
    include: { reports: { orderBy: { createdAt: "asc" }, take: 1 } },
  })
  const found = ids.flatMap((id) => rows.find((row) => row.id === id) ?? [])
  return Promise.all(
    found.map(async (row) => {
      const first = row.reports[0]?.text
      return {
        number: row.number,
        status: await statusOf(db, row),
        reportCount: row.reportCount,
        similarity: similarity.get(row.id) ?? null,
        maybe: row.id === issue.maybeDuplicateOfId,
        text: `${issueTitle(row.title, first)}\n${first ?? ""}`,
      }
    }),
  )
}

const NAMED = 10
/** "#12" or "issue 12", but not the "owner/repo#12" of a forge. */
const NAMES = /(?:(?<![\w/&-])#|\bissue #?)(\d{1,9})\b/gi

const numbersIn = (texts: string[]) =>
  texts.flatMap((text) =>
    [...text.matchAll(NAMES)].map((match) => Number(match[1])),
  )

/**
 * The issues that are named and not listed already: this one may depend on one
 * of them. A report names only its own app's, unless trusted people wrote all.
 */
async function namedIssues(
  db: Db,
  issue: Pick<Issue, "id" | "orgId" | "appId" | "confidential">,
  said: { byTeam: number[]; inReports: number[] },
  trusted: boolean,
  listed: PromptCandidate[],
): Promise<PromptNamed[]> {
  const anywhere = trusted ? [...said.byTeam, ...said.inReports] : said.byTeam
  const rows = await db.issue.findMany({
    where: {
      orgId: issue.orgId,
      id: { not: issue.id },
      NOT: { number: { in: listed.map((other) => other.number) } },
      ...(issue.confidential ? {} : { confidential: false }),
      OR: [
        { number: { in: anywhere } },
        {
          number: { in: said.inReports },
          appId: issue.appId,
          appUndecided: false,
        },
      ],
    },
    orderBy: { number: "desc" },
    take: NAMED,
    include: { reports: { orderBy: { createdAt: "asc" }, take: 1 } },
  })
  return Promise.all(
    rows.map(async (row) => {
      const first = row.reports[0]?.text
      const own = row.appId === issue.appId && !row.appUndecided
      return {
        number: row.number,
        status: await (own ? statusOf(db, row) : openStatus(db, row)),
        text: own ? `${issueTitle(row.title, first)}\n${first ?? ""}` : null,
      }
    }),
  )
}

/** What an earlier hold waited for. Null: it waited for nothing. */
async function waitedFor(
  db: Db,
  issue: Pick<Issue, "confidential" | "appId">,
  { waitsForId, waitsForPull, waitsForRepoId, pullEnded }: Verdict,
  trusted: boolean,
  listed: NamedPull[],
) {
  if (waitsForPull) {
    const repo =
      waitsForRepoId &&
      (await db.repo.findUnique({
        where: { id: waitsForRepoId },
        include: { apps: { where: { appId: issue.appId } } },
      }))
    const mayBeSaid =
      repo &&
      (trusted ||
        repo.private === false ||
        repo.apps.length > 0 ||
        listed.some((pull) => sameRepo(pull.repo, repo.fullName)))
    return {
      number: null,
      pull: mayBeSaid
        ? `pull request ${waitsForPull} of ${repo.fullName}`
        : "a pull request",
      now: PULL_ENDED[pullEnded ?? ""] ?? "still open",
    }
  }
  const found = waitsForId ? await standingOf(db, waitsForId) : null
  if (!found) return null
  return {
    number:
      found.issue.confidential && !issue.confidential
        ? null
        : found.issue.number,
    now: WAITED[found.standing],
  }
}

const PULL_ENDED: Record<string, string> = {
  merged: "merged",
  closed: "closed without being merged",
  gone: "not there any more",
}

const WAITED = {
  waiting: "still unsolved",
  merged: ONLY_BY_HAND,
  live: "solved",
  closed: "closed without a change",
}

async function ask(
  runModel: ReviewModel,
  input: {
    model: string
    messages: ModelMessage[]
    repoIds: string[]
    canChooseDelivery: boolean
    readNames: string[]
    lookup: ToolLookup | null
    canSync: boolean
  },
): Promise<unknown> {
  const canUseTools = input.lookup !== null
  const result = await runModel({
    context: null,
    purpose: "review",
    model: input.model,
    instructions: reviewerBrief(
      input.canChooseDelivery,
      input.readNames.length > 0,
      canUseTools,
    ),
    messages: input.messages,
    tools: {
      [VERDICT_TOOL]: tool({
        description: "Gives your verdict on the issue.",
        inputSchema: jsonSchema(verdictToolSchema({ ...input, canUseTools })),
      }),
      ...input.lookup?.tools(),
    },
    // Each look is a step, and the verdict ends it.
    ...(canUseTools ? { stopWhen: stepCountIs(LOOKUPS_MAX + 2) } : {}),
    // Not "required": some models refuse a forced tool call. The brief asks
    // for it, and an answer without one is asked for again.
    toolChoice: "auto",
    maxOutputTokens: MAX_OUTPUT_TOKENS,
  })
  return result.toolCalls.find((call) => call.toolName === VERDICT_TOOL)?.input
}

/** What the schema cannot say: the repository and the other issue exist. */
async function unusable(
  db: Db,
  issue: Issue,
  decision: VerdictInput,
  repoIds: string[],
  /** The numbers of the issues it was shown. */
  shown: number[],
  pulls: NamedPull[],
): Promise<string | null> {
  const effect =
    decision.kind === "human_review" ? decision.recommended : decision
  if (effect.kind === "fix" && !repoIds.includes(effect.repoId)) {
    return "repoId is not one of the repositories offered"
  }
  if (effect.kind === "duplicate") {
    const target = await duplicateTarget(db, issue, effect.duplicateOf)
    if (!target.ok) return target.message
    // Its reporters would follow that one from then on: a person's choice.
    if (target.target.confidential && !issue.confidential) {
      return "duplicateOf is not one of the issues offered"
    }
    if (effect.reopen && target.target.status === "closed") {
      if (!shown.includes(effect.duplicateOf)) {
        return "duplicateOf is not one of the issues offered"
      }
      const no = cannotReopen(issue, target.target)
      if (no) return no
    }
  }
  if (effect.kind === "hold" && effect.waitsFor) {
    if (!shown.includes(effect.waitsFor)) {
      return "waitsFor is not one of the issues offered"
    }
    const found = await holdTarget(db, issue, effect)
    if (!found.ok) return found.message
    // What it was closed into.
    if (found.target?.issue?.confidential && !issue.confidential) {
      return "waitsFor is not one of the issues offered"
    }
  } else if (effect.kind === "hold" && effect.waitsForPull) {
    const { repo, number } = effect.waitsForPull
    const pull = pulls.find(
      (one) => one.number === number && sameRepo(one.repo, repo),
    )
    if (!pull) return "waitsForPull is not one of the pull requests listed"
    if (pull.state !== "open") {
      return `waitsForPull: that one is ${pull.state}, so there is nothing to wait for`
    }
  }
  return null
}

/** Drops a delivery, repositories or tools the reviewer was not offered. */
function offeredOnly(
  decision: VerdictInput,
  repos: { id: string; delivery: DeliveryChoice | null }[],
  readNames: string[],
  toolNames: Set<string> | undefined,
): VerdictInput {
  const strip = (effect: Decision): Decision => {
    if (effect.kind !== "fix") return effect
    const { delivery, reads = [], tools = [], repoId } = effect
    const offered = repos.find((repo) => repo.id === repoId)?.delivery
    const kept = reads.filter((read) => readNames.includes(read.repo))
    const named = tools.filter(({ tool }) => toolNames?.has(tool))
    return {
      kind: "fix",
      repoId,
      ...(delivery && offered ? { delivery } : {}),
      ...(kept.length > 0 ? { reads: kept } : {}),
      ...(named.length > 0 ? { tools: named } : {}),
    }
  }
  if (decision.kind === "human_review") {
    return { ...decision, recommended: strip(decision.recommended) }
  }
  return { ...strip(decision), reasoning: decision.reasoning } as VerdictInput
}

type Model = { runModel: ReviewModel; model: string }

export type Reviewed =
  /** `kind` is the verdict as stored, "close:<reason>" for a close. */
  | { kind: string }
  | { skipped: true }
  /** A session does it, once it is its turn. */
  | { queued: true }

/** Of other issues, the numbers of those whose text a session may read. */
async function readableNumbers(
  db: Db,
  orgId: string,
  others: { number: number }[],
): Promise<Set<number>> {
  const rows = await db.issue.findMany({
    where: { orgId, number: { in: others.map((other) => other.number) } },
    select: { id: true, number: true },
  })
  const may = await readable(
    db,
    rows.map(({ id }) => id),
  )
  return new Set(rows.flatMap(({ id, number }) => (may.has(id) ? number : [])))
}

export type Looked = NonNullable<Awaited<ReturnType<typeof lookAt>>>

/**
 * All that is known of one issue: what is asked about it, by whomever, and what
 * an answer may choose. Null: triage leaves it alone.
 */
export async function lookAt(
  db: Db,
  issueId: string,
  now: Date,
  /** Of other issues it gets only the text that it may read (`who-reads.ts`). */
  { forSession = false } = {},
) {
  const issue = await db.issue.findUnique({
    where: { id: issueId },
    include: {
      app: true,
      org: true,
      reports: {
        orderBy: { createdAt: "asc" },
        include: {
          reporter: { select: { externalId: true } },
          repo: { select: { id: true, fullName: true } },
          logs: { select: { name: true, bytes: true } },
        },
      },
      activity: {
        where: { type: { in: ["note", "fixer_comment"] } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      },
      verdicts: { orderBy: { createdAt: "desc" }, take: 5 },
      _count: { select: { watchers: true } },
    },
  })
  // Archived since the run began.
  if (!issue || issue.app.archivedAt) return null
  // The fixer began on it, or a person put it on hold, since then.
  if (issue.fixerSince || issue.heldAt) return null

  // Without rules nobody asked for a delivery, so none is offered.
  const hasRules = Boolean(issue.org.rules.trim() || issue.app.rules.trim())
  const asked = await changeAskedOf(db, issue.id)
  const all = (await fixReposToReview(db, issue.appId)).map((repo) =>
    hasRules ? repo : { ...repo, delivery: null },
  )
  // A change asked for in one repository is made there.
  const only = all.filter((repo) => asked && sameRepo(repo.fullName, asked))
  const notThere = asked !== null && only.length === 0
  const repos = asked ? only : all
  const repoIds = repos.map((repo) => repo.id)
  const canChooseDelivery = repos.some((repo) => repo.delivery)
  const options = (await readOptions(db, issue.orgId))(issue.appId)
  // Read before trust is judged: a comment that comes in between is not in it.
  const talked = await saidBefore(
    db,
    { orgId: issue.orgId, issueId: issue.id },
    { persons: false },
  )
  // A report could get what is shown here said back to its writer: other apps'
  // private repositories are only for a request that trusted people alone wrote.
  const trusted = await onlyTrustedWords(db, issue)
  // One repository to fix is not also one to read.
  const holds = (name: string) =>
    options.find((option) => sameRepo(option.fullName, name))?.holds ?? ""
  const moves = (trusted && !asked ? await movesFor(db, issue) : []).map(
    (move) => ({ ...move, holds: holds(move.fullName) }),
  )
  const reads = options
    .filter(
      (option) =>
        // A change asked for in one repository is made nowhere else.
        !notThere &&
        mayBeShown(option, trusted) &&
        !(repos.length === 1 && sameRepo(repos[0]!.fullName, option.fullName)),
    )
    .slice(0, READS_OFFERED)
    .map((option) =>
      trusted
        ? {
            ...option,
            changedFrom: repos
              .filter((repo) => isPaired(repo, option.fullName))
              .map((repo) => repo.fullName),
          }
        : { ...option, apps: [] },
    )
  // Without a repository to fix they are only there to know of.
  const readNames =
    repos.length > 0 ? reads.map((option) => option.fullName) : []
  const canSync =
    issue.app.pushIssuesToForge &&
    !issue.forgeUrl &&
    !issue.mainBranch &&
    !issue.outage &&
    !issue.confidential
  const requesters = await trustedReports(db, issue)
  const carried = await carriedTrust(db, issue.id)
  // Of a trusted request nobody else says what it waits for.
  const pulls = await namedPulls(
    db,
    issue,
    {
      byTeam: issue.activity
        .filter((entry) => entry.type === "note")
        .map((entry) => entry.body),
      inReports: (requesters.length > 0 ? requesters : issue.reports).map(
        (report) => report.text,
      ),
    },
    trusted,
  )
  const earlier = await Promise.all(
    issue.verdicts.reverse().map(async (verdict) => ({
      ...verdict,
      waited: await waitedFor(db, issue, verdict, trusted, pulls),
    })),
  )
  const near = await candidates(db, issue, now)
  const mentioned = await namedIssues(
    db,
    issue,
    {
      byTeam: [
        ...numbersIn(issue.activity.map((entry) => entry.body)),
        ...earlier.flatMap(({ waited }) => waited?.number ?? []),
      ],
      inReports: numbersIn(issue.reports.map((report) => report.text)),
    },
    trusted,
    near,
  )
  const others = [...near, ...mentioned]
  const open = forSession
    ? await readableNumbers(db, issue.orgId, others)
    : new Set(others.map((other) => other.number))
  const alike = near.map((other) =>
    open.has(other.number) ? other : { ...other, text: null },
  )
  const named = mentioned.map((other) =>
    other.text === null || open.has(other.number)
      ? other
      : { ...other, text: null, hidden: true },
  )
  const shown = [...alike, ...named].map((other) => other.number)
  const about = (limits?: PromptLimits) =>
    issueMessage({
      limits,
      repos: repos.map((repo) => ({ ...repo, holds: holds(repo.fullName) })),
      moves,
      notThere,
      reads,
      candidates: alike,
      named,
      pulls,
      issue: {
        number: issue.number,
        status: issue.status,
        appName: issue.app.name,
        createdAt: issue.createdAt,
        openedAt: issue.openedAt,
        reportCount: issue.reportCount,
        watchers: issue._count.watchers,
        reporters: new Set(issue.reports.map((row) => row.reporterId)).size,
        title: issue.title,
        reports: issue.reports.map((report) => ({
          ...report,
          from: fromLines(
            report,
            requesters.find((row) => row.reportId === report.id),
            carried,
          ),
          trust:
            carried && report.channel === "fixer"
              ? "of the request it came from"
              : report.trust,
          filedIn: report.forgeRef?.startsWith("issue:") ? report.repo : null,
        })),
        notes: issue.activity.map((entry) =>
          entry.type === "fixer_comment" ? scrub(entry.body) : entry.body,
        ),
        said: talked,
        earlier,
      },
    })
  return {
    issue,
    options,
    repos,
    /** Those a fix may be sent to: moving it there is a person's to say. */
    repoIds: [...repoIds, ...moves.map(({ id }) => id)],
    moves,
    readNames,
    canChooseDelivery,
    canSync,
    notThere,
    shown,
    /** Those that a hold may name, while they are open. */
    pulls,
    rules: rulesMessage(issue.org.rules, issue.app.rules),
    // Without a repository to fix there is no fixer to tell.
    instructions:
      repos.length > 0
        ? instructionsMessage(issue.org.fixInstructions, repos)
        : null,
    /** What a session looks up in place of it. */
    elsewhere: otherRepositories({ repos, moves, reads }),
    about,
  }
}

type Read = { answer: Answer } | { problem: string; bare?: Answer }

/** What an answer comes to, or why it cannot be used. */
export async function readVerdict(
  db: Db,
  { issue, repoIds, moves, pulls }: Looked,
  given: unknown,
  /** The numbers of the issues it was shown. */
  shown: number[],
): Promise<Read> {
  const read = readAnswer(given)
  if (!read.ok) return { problem: read.problem }
  const { answer } = read
  // To move an issue is a person's to say, also where they are trusted.
  const { decision } = answer
  if (
    decision.kind === "fix" &&
    moves.some(({ id }) => id === decision.repoId)
  ) {
    const { reasoning, ...recommended } = decision
    answer.decision = { kind: "human_review", recommended, reasoning }
  }
  const wrong = await unusable(
    db,
    issue,
    answer.decision,
    repoIds,
    shown,
    pulls,
  )
  if (wrong) return { problem: wrong }
  return answer.askProblem
    ? { problem: answer.askProblem, bare: answer }
    : { answer }
}

async function reviewOne(
  db: Db,
  issueId: string,
  run: ReviewRun,
  { runModel, model }: Model,
  now: Date,
): Promise<Result<Reviewed>> {
  const looked = await lookAt(db, issueId, now)
  if (!looked) return ok({ skipped: true })
  const { issue, repos, shown } = looked
  const messages = reviewMessages(
    looked.rules,
    looked.about(),
    looked.instructions,
  )
  const lookup = repos.length > 0 ? await toolLookup(db, issue) : null
  let answer: Answer | null = null
  /** A verdict whose card was not complete: better than none. */
  let bare: Answer | null = null
  let problem = "it did not call the tool"
  for (let attempt = 0; attempt < 2 && !answer; attempt++) {
    const given = await ask(runModel, {
      model,
      repoIds: looked.repoIds,
      canChooseDelivery: looked.canChooseDelivery,
      readNames: looked.readNames,
      lookup,
      canSync: looked.canSync,
      messages:
        attempt === 0
          ? messages
          : [
              ...messages,
              {
                role: "user",
                content: `Your last answer could not be used: ${problem}. Call ${VERDICT_TOOL} again.`,
              },
            ],
    })
    if (given === undefined) continue
    const read = await readVerdict(db, looked, given, shown)
    if ("answer" in read) answer = read.answer
    else {
      problem = read.problem
      bare = read.bare ?? bare
    }
  }
  return settleVerdict(db, looked, run, answer ?? bare, {
    lookup,
    seenAt: issue.updatedAt,
    now,
  })
}

/**
 * Carries out what was answered. Null: nothing usable was, so a person
 * decides. Skipped: the issue changed since `seenAt`.
 */
export async function settleVerdict(
  db: Db,
  looked: Looked,
  run: Pick<ReviewRun, "id" | "trigger">,
  answer: Answer | null,
  {
    lookup = null,
    seenAt,
    now,
    session = false,
  }: {
    lookup?: ToolLookup | null
    seenAt: Date
    now: Date
    /** It may know a repository that is not in what it was told. */
    session?: boolean
  },
): Promise<Result<{ kind: string } | { skipped: true }>> {
  const { issue, options, repos, readNames, canSync, notThere } = looked
  // What leaves the team never names a private repository unseen: a question
  // waits for a person, and a title or summary is left out.
  const effect =
    answer?.decision.kind === "human_review"
      ? answer.decision.recommended
      : answer?.decision
  const naming = await namingPrivate(
    db,
    issue.orgId,
    {
      question: effect?.kind === "ask" ? effect.question : null,
      title: answer?.title,
      publicSummary: answer?.publicSummary,
    },
    [
      ...options,
      ...issue.verdicts.flatMap((verdict) =>
        readsOf(verdict.reads).map((read) => ({
          fullName: read.repo,
          private: read.private,
        })),
      ),
    ],
    session
      ? null
      : [looked.rules, looked.instructions ?? "", looked.about()]
          .map((text) => JSON.stringify(text))
          .join("\n"),
    [
      issue.app.name,
      issue.app.slug,
      ...(repos.length === 1 ? [shortRepo(repos[0]!.fullName)] : []),
    ],
  )

  // Nor a tool that was looked up.
  const namesTool = (text: string | null | undefined) =>
    [...(lookup?.shown ?? [])].some((name) => text?.includes(name))

  const applied = await applyDecision(
    db,
    {
      issueId: issue.id,
      source: "ai",
      reviewRunId: run.id,
      now,
      triage: answer?.triage,
      decision: answer
        ? offeredOnly(answer.decision, repos, readNames, lookup?.shown)
        : {
            kind: "human_review",
            recommended: { kind: "hold" },
            reasoning: UNANSWERED,
          },
    },
    {
      expectedUpdatedAt: seenAt,
      replaceAwaiting: run.trigger === "single",
      unanswered: !answer,
      card: answer
        ? { ask: answer.ask, summary: answer.publicSummary ?? null }
        : undefined,
      held: answer && notThere ? FINDING.notThere : undefined,
      heldQuestion: naming.includes("question")
        ? READS.named
        : effect?.kind === "ask" && namesTool(effect.question)
          ? PCP.named
          : undefined,
    },
  )
  if (!applied.ok) {
    return applied.code === "CONFLICT" ? ok({ skipped: true }) : applied
  }

  const said = {
    title:
      naming.includes("title") || namesTool(answer?.title)
        ? undefined
        : answer?.title,
    publicSummary:
      naming.includes("publicSummary") || namesTool(answer?.publicSummary)
        ? undefined
        : answer?.publicSummary,
  }
  if (said.title || said.publicSummary) {
    await db.issue.update({ where: { id: issue.id }, data: said })
  }
  if (answer?.syncToForge && canSync) {
    // The verdict stands whether or not the forge takes the copy.
    const synced = await syncIssueToForge(db, issue.id).catch(() => null)
    if (!synced?.ok) console.warn(`[review] #${issue.number} was not synced`)
  }

  const { kind, closeReason } = applied.verdict
  return ok({ kind: kind === "close" ? `close:${closeReason}` : kind })
}

/**
 * What is public, and what each repository holds, may have changed since the
 * last run. A review does not fail over it.
 */
const readAnew = (db: Db, orgId: string) =>
  refreshRepos(db, orgId).catch((thrown: unknown) =>
    console.warn(`[review] repositories not read: ${safeWords(thrown)}`),
  )

async function carryOut(
  db: Db,
  run: ReviewRun,
  issues: { id: string; number: number }[],
  model: Model,
  now: Date | undefined,
): Promise<ReviewRun> {
  const counts: Record<string, number> = {}
  let reviewed = 0
  let error: string | null = null
  let failures = 0
  let cutOff = false
  await readAnew(db, run.orgId)
  for (const [i, { id, number }] of issues.entries()) {
    try {
      if (i > 0) {
        const { count } = await db.reviewRun.updateMany({
          where: { id: run.id, finishedAt: null },
          data: {
            pending: issues.slice(i).map((issue) => issue.id),
            aliveAt: new Date(),
          },
        })
        // Taken for dead, so another run may have the rest in hand.
        if (count === 0) break
      }
      const result = await reviewOne(db, id, run, model, now ?? new Date())
      failures = 0
      if (!result.ok) {
        error = `#${number}: ${result.message}`
      } else if ("kind" in result) {
        reviewed++
        counts[result.kind] = (counts[result.kind] ?? 0) + 1
        await db.reviewRun.update({
          where: { id: run.id },
          data: { issuesReviewed: reviewed, counts },
        })
      }
    } catch (thrown) {
      const words = safeWords(thrown)
      console.error(`[review] #${number} failed: ${words}`)
      const model = thrown instanceof ModelError ? thrown : null
      error = `#${number}: ${model?.sentence ?? `triage failed (${words}).`}`
      // The next issue would only fail the same way.
      if (++failures >= FAILURES_IN_A_ROW || (model && atOnce(model.reason))) {
        cutOff = model !== null
        break
      }
    }
  }
  // One that was taken for dead stays ended as it was.
  await db.reviewRun.updateMany({
    where: { id: run.id, finishedAt: null },
    data: {
      issuesReviewed: reviewed,
      counts,
      error,
      cutOff,
      finishedAt: new Date(),
    },
  })
  return db.reviewRun.findUniqueOrThrow({ where: { id: run.id } })
}

const running = new Set<string>()
const pending = new Set<Promise<unknown>>()

/** Tests: wait for the runs that were started in the background. */
export async function reviewsIdle(): Promise<void> {
  await Promise.allSettled([...pending])
}

function modelOf(
  db: Db,
  config: LlmConfig,
  chosen: string | null,
  /** They may just have raised the budget: do not wait for the next look. */
  byPerson: boolean,
): Model {
  return {
    runModel: reviewRunner(db, config, { evenWithoutBudget: byPerson }),
    model: modelFor(chosen, config),
  }
}

/** What a run takes: not an issue a person is having reviewed right now. */
export async function issuesForRun(
  db: Db,
  orgId: string,
  trigger: ReviewTrigger,
  /** Organization.reviewOnArrival: new issues do not wait for the schedule. */
  onArrival: boolean,
) {
  const inHand = await issuesInHand(db, orgId, new Date())
  const issues =
    trigger === "arrival"
      ? [
          ...(onArrival ? await issuesToReview(db, orgId, true) : []),
          ...(await issuesAnswered(db, orgId)),
          ...(await issuesFreed(db, orgId)),
        ]
      : await issuesToReview(db, orgId)
  return [...new Map(issues.map((issue) => [issue.id, issue])).values()].filter(
    (issue) => !inHand.has(issue.id),
  )
}

type Found = { id: string; number: number }[]
type Started = { runId: string; queued: number; done: Promise<ReviewRun> }

/**
 * With triage by sessions: what a session may read is put in line, and the
 * model judges the rest in a run of its own (`who-reads.ts`).
 */
async function shareOut(
  db: Db,
  org: Organization,
  input: { trigger: ReviewTrigger; now?: Date },
): Promise<Result<Started>> {
  const { trigger } = input
  const found = await issuesForRun(db, org.id, trigger, org.reviewOnArrival)
  const may = await readable(
    db,
    found.map(({ id }) => id),
  )
  const forSessions = found.filter(({ id }) => may.has(id))
  const others = found.filter(({ id }) => !may.has(id))
  if (others.length === 0) return ok(await queueRun(db, org, input, found))
  const inLine =
    forSessions.length > 0 ? await queueRun(db, org, input, forSessions) : null
  const away = await modelAway(db, { byPerson: trigger === "manual" })
  const judged = away
    ? fail("UNAVAILABLE", away.why)
    : await startModelRun(db, org, input, others)
  // The others stay as they are: a later run takes them.
  if (!judged.ok) return inLine ? ok(inLine) : judged
  return ok({
    runId: inLine?.runId ?? judged.runId,
    queued: (inLine?.queued ?? 0) + judged.queued,
    done: judged.done,
  })
}

/**
 * Such a run only puts its issues in line, and none is in the way of another.
 * The sessions end it (`endTriage`).
 */
async function queueRun(
  db: Db,
  org: Organization,
  { trigger }: { trigger: ReviewTrigger },
  found: Found,
): Promise<Started> {
  const places = await placeIssues(
    db,
    org.id,
    found.map(({ id }) => id),
  )
  if (places.length > 0) await readAnew(db, org.id)
  const { run, waiting } = await db.$transaction(async (tx) => {
    await lockRuns(tx, org.id)
    const now = new Date()
    await endDeadRuns(tx, org.id, now)
    const others = await tx.reviewRun.findMany({
      where: aliveRuns(org.id, now),
      select: { pending: true },
    })
    const inHand = new Set(others.flatMap(({ pending }) => pending))
    const waiting = places.filter(({ id }) => !inHand.has(id))
    const run = await tx.reviewRun.create({
      data: {
        orgId: org.id,
        trigger,
        pending: waiting.map(({ id }) => id),
        aliveAt: now,
        ...(waiting.length === 0 ? { finishedAt: now } : {}),
      },
    })
    await queueSessions(tx, run, waiting, now)
    return { run, waiting }
  })
  await wakeQueues(db, waiting)
  return { runId: run.id, queued: waiting.length, done: Promise.resolve(run) }
}

/** `running` knows this process alone: another container may start one too. */
const lockRuns = (tx: DbTx, orgId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`review:${orgId}`}, 0))`

/**
 * Starts a run over an organization's open issues, or on arrival only over the
 * new ones and those that waited for another issue, and returns at once. A run
 * over all of them can take an hour: one on arrival goes on beside it, with what
 * that one does not have in hand.
 */
export async function startReviewRun(
  db: Db,
  input: { orgId: string; trigger: ReviewTrigger; now?: Date },
): Promise<Result<Started>> {
  const org = await db.organization.findUnique({ where: { id: input.orgId } })
  if (!org) return fail("NOT_FOUND", "That organization does not exist.")
  const off = await triageOff(db, org)
  if (off) return fail("UNAVAILABLE", off)
  return org.triageBy === "sessions"
    ? shareOut(db, org, input)
    : startModelRun(db, org, input)
}

/**
 * An issue that waited for a session, and that none may read any more: the
 * model judges it. False: it cannot now, so a later run or a person does.
 */
export async function passToModel(
  db: Db,
  issue: { id: string; number: number; orgId: string },
  trigger: ReviewTrigger,
): Promise<boolean> {
  const org = await db.organization.findUniqueOrThrow({
    where: { id: issue.orgId },
  })
  if (await modelAway(db)) return false
  // Beside whatever runs: nothing else would come back for this one.
  const started = await startModelRun(db, org, { trigger }, [issue], true)
  return started.ok
}

/** The model judges what a run takes, or `given`, in the background. */
async function startModelRun(
  db: Db,
  org: Organization,
  input: { trigger: ReviewTrigger; now?: Date },
  given?: Found,
  beside = false,
): Promise<Result<Started>> {
  const config = llmConfig()

  const busy = () => fail("CONFLICT", "Triage is already running.")
  const arrival = input.trigger === "arrival"
  const key = beside
    ? `beside:${given?.[0]?.id}`
    : arrival
      ? `arrival:${org.id}`
      : org.id
  if (running.has(key)) return busy()
  running.add(key)
  let started = false
  try {
    const found =
      given ??
      (await issuesForRun(db, org.id, input.trigger, org.reviewOnArrival))
    const model = modelOf(db, config, org.model, input.trigger === "manual")
    const begun = await db.$transaction(async (tx) => {
      await lockRuns(tx, org.id)
      const now = new Date()
      await endDeadRuns(tx, org.id, now)
      const others = await tx.reviewRun.findMany({
        where: aliveRuns(org.id, now),
        select: {
          trigger: true,
          pending: true,
          _count: { select: { sessions: true } },
        },
      })
      const inTheWay = others.some(
        ({ trigger, _count }) =>
          !beside &&
          _count.sessions === 0 &&
          (arrival ? trigger === "arrival" : trigger !== "single"),
      )
      if (inTheWay) return null
      // One of them may have begun since the issues were read.
      const inHand = new Set(others.flatMap(({ pending }) => pending))
      const issues = found.filter(({ id }) => !inHand.has(id))
      const run = await tx.reviewRun.create({
        data: {
          orgId: org.id,
          trigger: input.trigger,
          model: model.model,
          pending: issues.map((issue) => issue.id),
          aliveAt: now,
        },
      })
      return { run, issues }
    })
    if (!begun) return busy()
    const { run, issues } = begun
    const done = whileAlive(db, run.id, () =>
      carryOut(db, run, issues, model, input.now),
    ).finally(() => running.delete(key))
    started = true
    pending.add(done)
    void done
      .catch((error) =>
        console.error(
          "[review] run failed",
          error instanceof Error ? error.name : "error",
        ),
      )
      .finally(() => pending.delete(done))
    return ok({ runId: run.id, queued: issues.length, done })
  } finally {
    if (!started) running.delete(key)
  }
}

/**
 * "Triage again": one issue, awaited, or put in line for a session that may
 * read it.
 */
export async function reviewIssue(
  db: Db,
  input: {
    issueId: string
    now?: Date
    /** Who pressed it. Their press ends a hold, as any other decision does. */
    by?: Decider
  },
): Promise<Result<Reviewed>> {
  const issue = await db.issue.findUnique({
    where: { id: input.issueId },
    include: { org: true, app: true },
  })
  if (!issue) return fail("NOT_FOUND", "That issue does not exist.")
  const off = await triageOff(db, issue.org)
  if (off) return fail("UNAVAILABLE", off)
  if (issue.app.archivedAt) {
    return fail("CONFLICT", removalStrings.archivedFirst(issue.app.name))
  }
  if (issue.appUndecided) return fail("CONFLICT", forgeErrors.chooseApp)
  if (issue.fixerSince) return fail("CONFLICT", STATE_ERRORS.withFixer)
  const { by } = input
  if (issue.heldAt && !by) return fail("CONFLICT", STATE_ERRORS.held)
  if (issue.status === "closed" || issue.status === "fix_running") {
    return fail(
      "CONFLICT",
      issue.status === "closed"
        ? "The issue is closed. Reopen it first."
        : "A fix is running for this issue.",
    )
  }
  const byModel =
    issue.org.triageBy === "api" || !(await sessionMayRead(db, issue.id))
  const away = byModel && (await modelAway(db, { byPerson: true }))
  if (away) return fail("UNAVAILABLE", away.why)
  const model = byModel ? modelOf(db, llmConfig(), issue.org.model, true) : null
  const waiting = model ? [] : await placeIssues(db, issue.orgId, [issue.id])
  await readAnew(db, issue.orgId)
  // Under the lock, so that a second press finds the first one's run.
  const run = await withIssueLock(issue.id, async () => {
    if (await isBeingReviewed(db, issue, new Date())) return null
    if (by) {
      const now = input.now ?? new Date()
      await endHold(db, { issueId: issue.id, by, now })
    }
    return db.$transaction(async (tx) => {
      const run = await tx.reviewRun.create({
        data: {
          orgId: issue.orgId,
          trigger: "single",
          model: model?.model ?? null,
          pending: [issue.id],
          aliveAt: new Date(),
        },
      })
      await queueSessions(tx, run, waiting, new Date())
      return run
    })
  })
  if (!run) return fail("CONFLICT", "This issue is being triaged already.")
  if (!model) {
    await wakeQueues(db, waiting)
    return ok({ queued: true })
  }
  let result: Result<Reviewed>
  try {
    result = await whileAlive(db, run.id, () =>
      reviewOne(db, issue.id, run, model, input.now ?? new Date()),
    )
  } catch (thrown) {
    console.error(`[review] #${issue.number} failed: ${safeWords(thrown)}`)
    result = fail(
      "UNAVAILABLE",
      thrown instanceof ModelError
        ? thrown.sentence
        : "Triage failed. Try again.",
    )
  }
  const reviewed = result.ok && "kind" in result
  await db.reviewRun.update({
    where: { id: run.id },
    data: {
      issuesReviewed: reviewed ? 1 : 0,
      counts: reviewed ? { [(result as { kind: string }).kind]: 1 } : {},
      error: result.ok ? null : result.message,
      finishedAt: new Date(),
    },
  })
  return result
}
