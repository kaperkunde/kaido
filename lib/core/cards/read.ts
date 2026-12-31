import { FINDING } from "@/lib/strings/findings"
import { wantsMove } from "@/lib/core/fix/handover"
import { changeTarget } from "@/lib/core/fix/companion"
import { batchViews } from "@/lib/core/batches/view"
import { CI } from "@/lib/core/fix/states"
import { ASKS_PERMISSION, askedPermission } from "@/lib/core/fix/permission"
import { aheadFrom } from "@/lib/core/fix/origin"
import { restOf } from "@/lib/core/fix/rest"
import { fixerName, fixerRows } from "@/lib/core/fix/fixer"
import { goesOnWithFix, liveRun } from "@/lib/core/fix/live"
import { itemsOf } from "@/lib/core/issues/overview"
import { rowInclude } from "@/lib/core/issues/query"
import { storedRun } from "@/lib/core/main/checks"
import { shortRepo } from "@/lib/core/issues/labels"
import { movesTo, moveWarning } from "@/lib/core/issues/move"
import { accessAsked } from "@/lib/core/fix/access"
import { callsAsked } from "@/lib/core/pcp/calls"
import { sameRepo } from "@/lib/core/repos/reads"
import {
  listOpenPulls,
  type OpenPullsFilter,
  type PullRow,
} from "@/lib/core/pulls/list"
import { triageOff } from "@/lib/core/review/session-queue"
import { lastFix, whyOf } from "@/lib/core/review/try-again"
import { issueStates, issuesIn, type IssueState } from "@/lib/core/state/read"
import type { Reason } from "@/lib/core/state/types"
import { paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import type { FixerConnection, FixRun } from "@/lib/generated/prisma/client"
import { forgeNames } from "@/lib/strings/forge"
import { TRY_AGAIN } from "@/lib/strings/state"

import { issueCard, type IssueCardFacts } from "./issue"
import { pullCard } from "./pull"
import { releasePull } from "./release"
import type { CardView } from "./types"
import { firstSentences } from "./words"

/** Reads what the cards need, for one issue or pull request or for a list. */

const keyOf = ({ repoId, number }: { repoId: string; number: number }) =>
  `${repoId} ${number}`

/** How a fix run ended without solving its issue. */
const ENDED: Reason[] = ["failed", "stopped", "no_pull_request", "reopened"]

/**
 * Where a person can have a run tried again, or null without a choice. By what
 * is stored: the press asks the providers.
 */
function retryAt(
  run: FixRun,
  confidential: boolean,
  repos: { id: string; private: boolean | null }[],
  fixers: FixerConnection[],
): IssueCardFacts["retry"] {
  if (run.state !== "failed" && run.state !== "cancelled") return null
  // Its pull request stays with the session that opened it.
  if (run.prNumber) return null
  const open =
    !confidential &&
    repos.find(({ id }) => id === run.repoId)?.private === false
  const able = fixers.filter((row) => row.enabled && (open || row.privateRepos))
  return able.length > 1
    ? {
        runId: run.id,
        providers: able.map((row) => ({ id: row.id, name: fixerName(row) })),
      }
    : null
}

/**
 * Where fixing is turned on for a repository that a merged fix left something
 * for, or null.
 */
async function setUpFor(db: Db, issueId: string): Promise<string | null> {
  const run = await lastFix(db, issueId)
  const rest = run && (await restOf(db, run))
  if (!rest) return null
  if (rest.place && !rest.place.fixingEnabled) {
    return paths.fixSetup(rest.place.id)
  }
  if (rest.open || rest.held !== "no_repo") return null
  const linked = await db.repo.findMany({
    where: { orgId: run.orgId, connection: { provider: "github" } },
    select: { id: true, fullName: true, fixingEnabled: true },
  })
  const repo = linked.find(({ fullName }) =>
    sameRepo(fullName, rest.change!.repository),
  )
  if (!repo) return paths.repositories()
  return repo.fixingEnabled ? null : paths.fixSetup(repo.id)
}

async function issueCardsOf(
  db: Db,
  orgId: string,
  states: ReadonlyMap<string, IssueState>,
  pulls: ReadonlyMap<string, CardView>,
  now: Date,
): Promise<Map<string, CardView>> {
  const ids = [...states.keys()]
  if (ids.length === 0) return new Map()
  const issues = { in: ids }
  const [rows, calls, access, asking, setups, runs, fixers] = await Promise.all(
    [
      db.issue.findMany({
        where: { id: issues },
        include: {
          ...rowInclude,
          mainChecks: {
            where: { state: "failing" },
            take: 1,
            select: { latest: true },
          },
          forgeRepo: {
            select: {
              private: true,
              connection: { select: { provider: true } },
            },
          },
        },
        orderBy: { number: "asc" },
      }),
      callsAsked(db, orgId),
      accessAsked(db, orgId),
      db.fixRun.findMany({
        where: { issueId: issues, ...ASKS_PERMISSION },
        select: {
          id: true,
          issueId: true,
          sessionId: true,
          sessionUrl: true,
          state: true,
          blockedOn: true,
          timeline: true,
        },
      }),
      db.repo.findMany({
        where: { orgId },
        select: {
          id: true,
          strategy: true,
          targetBranch: true,
          rulesChooseDelivery: true,
          private: true,
          connection: { select: { provider: true } },
        },
      }),
      db.fixRun.findMany({
        where: { issueId: issues, reproduceOnly: false },
        orderBy: { number: "asc" },
        select: { issueId: true, repoId: true },
      }),
      fixerRows(db),
    ],
  )
  const items = await itemsOf(db, orgId, rows, states)
  const deliveries = Object.fromEntries(setups.map((one) => [one.id, one]))
  const fixedIn = new Map(runs.map((run) => [run.issueId, run.repoId]))
  const org = await db.organization.findUniqueOrThrow({ where: { id: orgId } })
  const reviewer = (await triageOff(db, org)) === null
  const githubRepos = new Set(
    setups
      .filter(({ connection }) => connection.provider === "github")
      .map(({ id }) => id),
  )

  const cards = new Map<string, CardView>()
  for (const [index, row] of rows.entries()) {
    const item = items[index]!
    const state = states.get(row.id)!
    const run = await liveRun(db, row.id)
    const triedAgain = item.ask?.question === TRY_AGAIN.question
    const ended =
      state.state === "needs_you" && (state.reason !== "question" || triedAgain)
        ? (run ?? (await lastFix(db, row.id)))
        : null
    // Its story is only read where the card tells it.
    const last = state.reason === "question" ? null : ended
    const permission = asking.find(({ issueId }) => issueId === row.id)
    const { forgeRepo } = row
    const move =
      item.recommended?.kind === "fix"
        ? await movesTo(db, row, item.recommended.repoId)
        : null
    const { recommended } = item
    const asksFix =
      state.reason === "question" && !item.question && recommended !== null
    const ahead =
      asksFix && recommended.kind === "fix" && !move
        ? await aheadFrom(db, row.id, recommended.repoId)
        : null
    const requested = run?.state === "paused" ? await wantsMove(db, run) : null
    const offered =
      requested && FINDING.moveQuestion({ ...requested, off: true })
    const held =
      run?.state === "paused" && !requested
        ? await db.fixerFinding.findFirst({
            where: {
              fixRunId: run.id,
              held: "no_repo",
              wait: true,
              issueId: null,
            },
            orderBy: { createdAt: "desc" },
          })
        : null
    const target = held?.repository
      ? await changeTarget(db, row.orgId, held.repository)
      : null
    cards.set(
      row.id,
      issueCard({
        item,
        state,
        about: firstSentences(row.publicSummary ?? row.reports[0]?.text ?? ""),
        deliveries,
        tool:
          calls.find(({ issueNumber }) => issueNumber === row.number) ?? null,
        access:
          access.find(({ issueNumber }) => issueNumber === row.number) ?? null,
        permission: permission
          ? {
              runId: permission.id,
              sessionUrl: permission.sessionUrl,
              wants: null,
              why: null,
              ...askedPermission(permission),
            }
          : null,
        fixedIn: fixedIn.get(row.id) ?? null,
        busy: run !== null && !goesOnWithFix(run),
        blocked:
          requested &&
          // Another app's, with fixing on, is asked for as any move is, unless
          // fixing was off when the question was put.
          (requested.off || !requested.app || item.ask?.question === offered) &&
          item.recommended?.kind === "fix" &&
          item.recommended.repoId === requested.repoId
            ? {
                ...requested,
                warning: await moveWarning(db, row, requested.repoId),
              }
            : held && target?.reason
              ? {
                  findingId: held.id,
                  reason: target.reason,
                  repoId: target.repo?.id,
                  title: held.title,
                  body: held.body,
                }
              : null,
        move: move && {
          ...move,
          warning: await moveWarning(db, row, move.repoId),
        },
        ahead: ahead && {
          from: ahead.askers.map(({ fullName }) => fullName),
          to: ahead.target,
        },
        setUp:
          asksFix && ["close", "hold"].includes(recommended.kind)
            ? await setUpFor(db, row.id)
            : null,
        mayTriage:
          reviewer &&
          row.fixerSince === null &&
          row.status !== "fix_running" &&
          !row.mainBranch,
        run: last && {
          sessionUrl: last.sessionUrl,
          prUrl: last.prUrl,
          github: githubRepos.has(last.repoId),
          why: ENDED.includes(state.reason) ? whyOf(last) : null,
        },
        retry: ended && retryAt(ended, row.confidential, setups, fixers),
        live: run && {
          began: run.sessionId !== null,
          into: run.strategy === "merge_dev" ? run.targetBranch : null,
          blockedOn: run.blockedOn,
          outside: run.outsideNote,
          batch:
            run.ciState === CI.batch
              ? ((await batchViews(db, [run.repoId])).get(
                  `${run.repoId}#${run.prNumber}`,
                )?.says ?? null)
              : null,
        },
        inLine: row.fixerSince === null && row.status === "fix_running",
        copy:
          row.forgeNumber && forgeRepo && !row.confidential
            ? {
                forge: forgeNames[forgeRepo.connection.provider],
                // Not known: said as if it were.
                public: forgeRepo.private !== true,
              }
            : null,
        release:
          state.reason === "package" && run?.releaseRepoId
            ? await releasePull(db, orgId, run.releaseRepoId, now)
            : null,
        mainRun: storedRun(row.mainChecks[0]?.latest)?.url ?? null,
        pull: state.pull ? (pulls.get(keyOf(state.pull)) ?? null) : null,
      }),
    )
  }
  return cards
}

/** What a pull request belongs to: its issue's app, else its only one. */
async function pullFacts(db: Db, rows: PullRow[]) {
  const repos = new Map(
    (
      await db.repo.findMany({
        where: { id: { in: [...new Set(rows.map((row) => row.repoId))] } },
        select: {
          id: true,
          private: true,
          apps: {
            where: { app: { archivedAt: null } },
            select: { app: { select: { name: true } } },
          },
        },
      })
    ).map((repo) => [repo.id, repo]),
  )
  // Nothing is written on the forge for a confidential issue.
  const kept = new Set(
    (
      await db.fixRun.findMany({
        where: {
          repoId: { in: [...repos.keys()] },
          prNumber: { in: rows.map((row) => row.number) },
          issue: { confidential: true },
        },
        select: { repoId: true, prNumber: true },
      })
    ).map((run) => `${run.repoId} ${run.prNumber}`),
  )
  return (pull: PullRow) => {
    const repo = repos.get(pull.repoId)
    const [only, ...others] = repo?.apps ?? []
    return {
      app:
        pull.issue?.app ??
        (only && others.length === 0 ? only.app.name : shortRepo(pull.repo)),
      copy: kept.has(`${pull.repoId} ${pull.number}`)
        ? null
        : {
            forge: forgeNames[pull.github ? "github" : "forgejo"],
            public: repo?.private !== true,
          },
    }
  }
}

/** Where its fixer, or its Fix, is that of an open issue. */
const withIssue = (pull: PullRow) =>
  pull.issue?.open === true && (pull.fixRun?.working || pull.onIssue)

export async function pullCards(
  db: Db,
  orgId: string,
  rows: PullRow[],
  now = new Date(),
): Promise<CardView[]> {
  const factsOf = await pullFacts(db, rows)
  const asked = rows.filter(withIssue).map((pull) => pull.issue!.id)
  const issues =
    asked.length > 0
      ? await issueCardsOf(
          db,
          orgId,
          await issueStates(db, orgId, { id: { in: asked } }, now),
          new Map(),
          now,
        )
      : new Map<string, CardView>()
  return rows.map((pull) =>
    pullCard({
      pull,
      ...factsOf(pull),
      issue: withIssue(pull) ? (issues.get(pull.issue!.id) ?? null) : null,
    }),
  )
}

/** The pull requests that a list shows, each as its card. */
export async function listPullCards(
  db: Db,
  orgId: string,
  filter: OpenPullsFilter,
  now = new Date(),
) {
  const { items, ...rest } = await listOpenPulls(db, orgId, filter, now)
  return {
    ...rest,
    rows: items,
    cards: await pullCards(db, orgId, items, now),
  }
}

/** One pull request, as long as Kaido knows it as open or just now over. */
export async function pullPage(
  db: Db,
  orgId: string,
  at: { repoId: string; number: number },
  now = new Date(),
): Promise<{ card: CardView; pull: PullRow } | null> {
  const { rows, cards } = await listPullCards(db, orgId, at, now)
  return cards[0] && rows[0] ? { card: cards[0], pull: rows[0] } : null
}

async function withPulls(
  db: Db,
  orgId: string,
  states: ReadonlyMap<string, IssueState>,
  now: Date,
) {
  const wanted = new Set(
    [...states.values()].flatMap(({ pull }) => (pull ? [keyOf(pull)] : [])),
  )
  if (wanted.size === 0) return issueCardsOf(db, orgId, states, new Map(), now)
  const { all } = await listOpenPulls(db, orgId, {}, now)
  const rows = all.filter((pull) => wanted.has(keyOf(pull)))
  const cards = await pullCards(db, orgId, rows, now)
  return issueCardsOf(
    db,
    orgId,
    states,
    new Map(rows.map((pull, index) => [keyOf(pull), cards[index]!])),
    now,
  )
}

export async function cardOfIssue(
  db: Db,
  orgId: string,
  number: number,
  now = new Date(),
): Promise<CardView | null> {
  const states = await issueStates(db, orgId, { number }, now)
  const cards = await withPulls(db, orgId, states, now)
  return [...cards.values()][0] ?? null
}

/** The issues of a list, in its order. */
export async function issueCards(
  db: Db,
  orgId: string,
  numbers: number[],
  now = new Date(),
): Promise<CardView[]> {
  if (numbers.length === 0) return []
  const states = await issueStates(db, orgId, { number: { in: numbers } }, now)
  const cards = [...(await withPulls(db, orgId, states, now)).values()]
  const at = new Map(cards.map((card) => [card.href, card]))
  return numbers.flatMap((number) => at.get(paths.issue(number)) ?? [])
}

const SHOWN = 30

/** The issues that need a person, the oldest first: what the badge counts. */
export async function issueCardsForYou(
  db: Db,
  orgId: string,
  shown = SHOWN,
  now = new Date(),
): Promise<{ total: number; cards: CardView[] }> {
  const states = [...(await issuesIn(db, orgId, ["needs_you"], now))]
  const cards = await withPulls(db, orgId, new Map(states.slice(0, shown)), now)
  return { total: states.length, cards: [...cards.values()] }
}
