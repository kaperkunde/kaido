import { LIVE, OF_LIVE_APP } from "@/lib/core/apps/live"
import { openQuestion, readSaid } from "@/lib/core/fix/abandon"
import { readStored } from "@/lib/core/fix/ask"
import { stepsOf } from "@/lib/core/fix/rest"
import { unfiledOf } from "@/lib/core/fix/unfiled"
import { fixRepoView } from "@/lib/core/review/execute"
import { recommendationId } from "@/lib/core/review/recommendation"
import { scheduleView } from "@/lib/core/review/schedule"
import { issuesToReview } from "@/lib/core/review/select"
import { asksStep } from "@/lib/core/review/try-again"
import { whyVerdict } from "@/lib/core/review/why-you"
import { readOptions, readsShown } from "@/lib/core/repos/reads"
import { issuesIn, type IssueState } from "@/lib/core/state/read"
import type { Reason } from "@/lib/core/state/types"
import type { Db } from "@/lib/db"
import type { FixState, Prisma } from "@/lib/generated/prisma/client"

import { issueTitle, readRecommended, labelOfDecision } from "./labels"
import { appChoiceOf } from "./app-choice"
import { oldStatus } from "./old-status"
import { issueRow, repoNames, rowInclude } from "./query"

const DAY_MS = 24 * 60 * 60 * 1000
const QUEUE_SHOWN = 20

const RUNNING: FixState[] = [
  "queued",
  "starting",
  "session_running",
  "blocked",
  "branch_pushed",
  "pr_open",
  "waiting_ci",
  "waiting_outside",
]

type Row = Prisma.IssueGetPayload<{ include: typeof rowInclude }>

/** All that a card of one of these issues needs of its suggestion. */
export async function itemsOf(
  db: Db,
  orgId: string,
  rows: Row[],
  states: ReadonlyMap<string, IssueState>,
) {
  const [statusOf, names, readsOfApp, repos] = await Promise.all([
    oldStatus(
      db,
      rows.map((row) => row.id),
    ),
    repoNames(db, orgId),
    readOptions(db, orgId),
    db.repo.findMany({
      where: {
        orgId,
        fixingEnabled: true,
        connection: { provider: "github" },
      },
      orderBy: { fullName: "asc" },
      include: { apps: { select: { appId: true } } },
    }),
  ])
  return Promise.all(
    rows.map(async (row) => {
      const asked = await openQuestion(db, row.id)
      const waiting =
        row.verdicts[0]?.state === "awaiting_review" ? row.verdicts[0] : null
      // Only while the suggestion on screen is the one that asks.
      const open = asked && asked.note === waiting?.fixerNote ? asked : null
      const said = readSaid(waiting?.fixerNote ?? null)
      const recommended = readRecommended(waiting?.recommended)
      const unfiled = waiting && (await unfiledOf(db, row.id))
      const readRepos = row.appUndecided ? [] : readsOfApp(row.appId)
      return {
        ...issueRow(row, names, null, states.get(row.id), statusOf),
        appChoice: row.appUndecided ? await appChoiceOf(db, row) : null,
        question: open !== null,
        askedBy: open?.run ?? null,
        fixerNote: said.note,
        ask: readStored(waiting?.ask),
        /** Why the verdict that waits was not carried out. */
        whyYou: waiting
          ? await whyVerdict(db, {
              issue: row,
              app: row.app,
              verdict: waiting,
              recommended,
              question: open !== null,
              unfiled,
            })
          : null,
        /** A change that a merged fix still needs elsewhere. */
        unfiled,
        /** What only a person can do, where the question is whether it is done. */
        byHand: waiting && asksStep(waiting) ? await stepsOf(db, row.id) : null,
        closeAdvice: open && said.advice,
        fixerNoteStep: waiting?.fixerNoteStep ?? null,
        ...readsShown(waiting ?? undefined, recommended, readRepos),
        readRepos,
        recommended,
        recommendation: waiting
          ? recommendationId(
              waiting.id,
              recommended,
              recommended?.kind === "fix"
                ? (repos.find((repo) => repo.id === recommended.repoId) ?? null)
                : null,
            )
          : null,
        suggestion: recommended ? labelOfDecision(recommended, names) : null,
        fixRepos: repos
          .filter(
            (repo) =>
              !row.appUndecided &&
              repo.apps.some((link) => link.appId === row.appId),
          )
          .map(fixRepoView),
      }
    }),
  )
}

export type QueueItem = Awaited<ReturnType<typeof itemsOf>>[number]

/** Issues that wait for a person's decision or answer, oldest first. */
export async function reviewQueue(
  db: Db,
  orgId: string,
  take = QUEUE_SHOWN,
  now = new Date(),
) {
  const states = await issuesIn(db, orgId, ["needs_you", "triage"], now)
  const ids = (reasons: Reason[]) =>
    [...states]
      // What its pull request asks is that one's, not a suggestion of triage.
      .filter(([, { reason, pull }]) => !pull && reasons.includes(reason))
      .map(([id]) => id)
  const waiting = ids(["question", "app"])
  const [rows, preparing] = await Promise.all([
    db.issue.findMany({
      where: { id: { in: waiting } },
      include: rowInclude,
      orderBy: { number: "asc" },
      take,
    }),
    db.issue.findMany({
      where: { id: { in: ids(["writing"]) } },
      orderBy: { number: "asc" },
      select: {
        number: true,
        title: true,
        reports: {
          orderBy: { createdAt: "asc" },
          take: 1,
          select: { text: true },
        },
      },
    }),
  ])
  return {
    total: waiting.length,
    preparing: preparing.map(({ number, title, reports }) => ({
      number,
      title: issueTitle(title, reports[0]?.text),
    })),
    items: await itemsOf(db, orgId, rows, states),
  }
}

export async function overview(db: Db, orgId: string, now: Date) {
  const org = await db.organization.findUniqueOrThrow({ where: { id: orgId } })
  const [apps, repositories, newIssues, maybeDuplicates, fixing, waiting] =
    await Promise.all([
      db.app.findMany({
        where: { ...LIVE, orgId },
        orderBy: { createdAt: "asc" },
        select: { id: true, slug: true, name: true },
      }),
      db.repo.count({ where: { orgId } }),
      db.issue.count({
        where: {
          orgId,
          createdAt: { gt: new Date(now.getTime() - DAY_MS) },
        },
      }),
      db.issue.count({
        where: {
          ...OF_LIVE_APP,
          orgId,
          status: { not: "closed" },
          maybeDuplicateOfId: { not: null },
        },
      }),
      db.fixRun.count({ where: { orgId, state: { in: RUNNING } } }),
      issuesToReview(db, orgId),
    ])
  return {
    organization: org.name,
    apps,
    repositories,
    newIssues,
    maybeDuplicates,
    fixRunsInProgress: fixing,
    queuedForReview: waiting.length,
    schedule: scheduleView(org, now),
  }
}
