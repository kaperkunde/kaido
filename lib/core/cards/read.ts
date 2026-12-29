import { ASKS_PERMISSION, askedPermission } from "@/lib/core/fix/permission"
import { goesOnWithFix, liveRun } from "@/lib/core/fix/live"
import { itemsOf } from "@/lib/core/issues/overview"
import { rowInclude } from "@/lib/core/issues/query"
import { shortRepo } from "@/lib/core/issues/labels"
import { movesTo, moveWarning } from "@/lib/core/issues/move"
import { callsAsked } from "@/lib/core/pcp/calls"
import {
  listOpenPulls,
  type OpenPullsFilter,
  type PullRow,
} from "@/lib/core/pulls/list"
import { llmConfig } from "@/lib/core/review/llm"
import { issueStates, issuesIn, type IssueState } from "@/lib/core/state/read"
import { paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import { forgeNames } from "@/lib/strings/forge"

import { issueCard } from "./issue"
import { pullCard } from "./pull"
import type { CardView } from "./types"
import { firstSentences } from "./words"

/** Reads what the cards need, for one issue or pull request or for a list. */

const keyOf = ({ repoId, number }: { repoId: string; number: number }) =>
  `${repoId} ${number}`

async function issueCardsOf(
  db: Db,
  orgId: string,
  states: ReadonlyMap<string, IssueState>,
  pulls: ReadonlyMap<string, CardView>,
): Promise<Map<string, CardView>> {
  const ids = [...states.keys()]
  if (ids.length === 0) return new Map()
  const issues = { in: ids }
  const [rows, calls, asking, setups, runs] = await Promise.all([
    db.issue.findMany({
      where: { id: issues },
      include: {
        ...rowInclude,
        forgeRepo: {
          select: { private: true, connection: { select: { provider: true } } },
        },
      },
      orderBy: { number: "asc" },
    }),
    callsAsked(db, orgId),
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
      },
    }),
    db.fixRun.findMany({
      where: { issueId: issues, reproduceOnly: false },
      orderBy: { number: "asc" },
      select: { issueId: true, repoId: true },
    }),
  ])
  const items = await itemsOf(db, orgId, rows, states)
  const deliveries = Object.fromEntries(setups.map((one) => [one.id, one]))
  const fixedIn = new Map(runs.map((run) => [run.issueId, run.repoId]))
  const reviewer = llmConfig().enabled

  const cards = new Map<string, CardView>()
  for (const [index, row] of rows.entries()) {
    const item = items[index]!
    const state = states.get(row.id)!
    const run = await liveRun(db, row.id)
    const permission = asking.find(({ issueId }) => issueId === row.id)
    const { forgeRepo } = row
    const move =
      item.recommended?.kind === "fix"
        ? await movesTo(db, row, item.recommended.repoId)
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
        move: move && {
          ...move,
          warning: await moveWarning(db, row, move.repoId),
        },
        mayTriage:
          reviewer &&
          row.fixerSince === null &&
          row.status !== "fix_running" &&
          !row.mainBranch,
        inLine: row.fixerSince === null && row.status === "fix_running",
        copy:
          row.forgeNumber && forgeRepo && !row.confidential
            ? {
                forge: forgeNames[forgeRepo.connection.provider],
                // Not known: said as if it were.
                public: forgeRepo.private !== true,
              }
            : null,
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

/** Where a fixer's own question is what its pull request waits for. */
const asksOnIssue = (pull: PullRow) =>
  pull.fixRun?.working === true && pull.issue?.open === true

export async function pullCards(
  db: Db,
  orgId: string,
  rows: PullRow[],
  now = new Date(),
): Promise<CardView[]> {
  const factsOf = await pullFacts(db, rows)
  const asked = rows.filter(asksOnIssue).map((pull) => pull.issue!.id)
  const issues =
    asked.length > 0
      ? await issueCardsOf(
          db,
          orgId,
          await issueStates(db, orgId, { id: { in: asked } }, now),
          new Map(),
        )
      : new Map<string, CardView>()
  return rows.map((pull) =>
    pullCard({
      pull,
      ...factsOf(pull),
      issue: asksOnIssue(pull) ? (issues.get(pull.issue!.id) ?? null) : null,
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
  const wanted = [...states.values()].flatMap(({ pull }) => pull ?? [])
  const pulls = new Map<string, CardView>()
  for (const at of wanted) {
    const page = await pullPage(db, orgId, at, now)
    if (page) pulls.set(keyOf(at), page.card)
  }
  return issueCardsOf(db, orgId, states, pulls)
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
  const states = [...(await issuesIn(db, orgId, ["needs_you"], now))].filter(
    ([, { pull }]) => !pull,
  )
  const cards = await issueCardsOf(
    db,
    orgId,
    new Map(states.slice(0, shown)),
    new Map(),
  )
  return { total: states.length, cards: [...cards.values()] }
}
