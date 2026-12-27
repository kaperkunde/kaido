import { LIVE, OF_LIVE_APP } from "@/lib/core/apps/live"
import { openQuestion, readSaid } from "@/lib/core/fix/abandon"
import { readStored } from "@/lib/core/fix/ask"
import { fixRepoView } from "@/lib/core/review/execute"
import { recommendationId } from "@/lib/core/review/recommendation"
import { issuesToReview } from "@/lib/core/review/select"
import { readOptions, readsShown } from "@/lib/core/repos/reads"
import type { Db } from "@/lib/db"
import type { FixState } from "@/lib/generated/prisma/client"

import { issueTitle, readRecommended, labelOfDecision } from "./labels"
import { appChoiceOf } from "./app-choice"
import { issueRow, repoNames, rowInclude } from "./query"
import { beingPrepared, waitingForYou } from "./waiting"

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

/** Issues that wait for a person, oldest first. */
export async function reviewQueue(db: Db, orgId: string, take = QUEUE_SHOWN) {
  const where = waitingForYou(orgId)
  const [rows, total, names, readsOfApp, repos, preparing] = await Promise.all([
    db.issue.findMany({
      where,
      include: rowInclude,
      orderBy: { number: "asc" },
      take,
    }),
    db.issue.count({ where }),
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
    db.issue.findMany({
      where: beingPrepared(orgId),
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
  const choices = new Map(
    await Promise.all(
      rows
        .filter((row) => row.appUndecided)
        .map(async (row) => [row.id, await appChoiceOf(db, row)] as const),
    ),
  )
  const questions = new Map(
    await Promise.all(
      rows.map(
        async (row) => [row.id, await openQuestion(db, row.id)] as const,
      ),
    ),
  )
  return {
    total,
    preparing: preparing.map(({ number, title, reports }) => ({
      number,
      title: issueTitle(title, reports[0]?.text),
    })),
    items: rows.map((row) => {
      const asked = questions.get(row.id)
      // Only while the suggestion on screen is the one that asks.
      const open =
        asked && asked.note === row.verdicts[0]?.fixerNote ? asked : null
      const said = readSaid(row.verdicts[0]?.fixerNote ?? null)
      const recommended = readRecommended(row.verdicts[0]?.recommended)
      const readRepos = row.appUndecided ? [] : readsOfApp(row.appId)
      return {
        ...issueRow(row, names, null),
        appChoice: choices.get(row.id) ?? null,
        question: open !== null,
        askedBy: open?.run ?? null,
        fixerNote: said.note,
        ask: readStored(row.verdicts[0]?.ask),
        closeAdvice: open && said.advice,
        fixerNoteStep: row.verdicts[0]?.fixerNoteStep ?? null,
        ...readsShown(row.verdicts[0], recommended, readRepos),
        readRepos,
        recommended,
        recommendation:
          row.verdicts[0]?.state === "awaiting_review"
            ? recommendationId(
                row.verdicts[0].id,
                recommended,
                recommended?.kind === "fix"
                  ? (repos.find((repo) => repo.id === recommended.repoId) ??
                      null)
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
    schedule: {
      frequency: org.reviewFrequency,
      time: org.reviewTime,
      weekday: org.reviewWeekday,
      timezone: org.reviewTimezone,
      onArrival: org.reviewOnArrival,
    },
  }
}
