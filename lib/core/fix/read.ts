import { readsOf } from "@/lib/core/repos/reads"
import type { Db } from "@/lib/db"
import type { Prisma } from "@/lib/generated/prisma/client"

import { ABANDON, OUTSIDE } from "@/lib/strings/fix"

import { readCloseAdvice } from "./abandon"
import { questionOf, questionSelect } from "./question"
import { asksPerson } from "./states"
import { timelineOf } from "./store"

/** Fix runs as the screens and agents see them. */

export const runInclude = {
  issue: {
    select: {
      number: true,
      title: true,
      app: { select: { slug: true, name: true } },
      ...questionSelect,
    },
  },
  repo: { select: { id: true, fullName: true, parallelFixes: true } },
  waitingFor: { select: { issue: { select: { number: true } } } },
  buildsOn: { select: { issue: { select: { number: true } } } },
} satisfies Prisma.FixRunInclude

type Row = Prisma.FixRunGetPayload<{ include: typeof runInclude }>

export function runSummary(run: Row) {
  return {
    id: run.id,
    number: run.number,
    state: run.state,
    strategy: run.strategy,
    deliveryByRules: run.deliveryByRules,
    issueNumber: run.issue.number,
    issueTitle: run.issue.title,
    app: run.issue.app.slug,
    repoId: run.repo.id,
    repo: run.repo.fullName,
    prUrl: run.prUrl,
    trustedBy: run.trustedName,
    step: run.step,
    reproduceOnly: run.reproduceOnly,
    abandonReason: run.abandonReason,
    question: questionOf(run, run.issue),
    outOfUsage: run.state === "queued" && run.limitedAt !== null,
    waitingFor: run.waitingFor && {
      issueNumber: run.waitingFor.issue.number,
      until: run.waitUntil ?? "merged",
      since: (run.waitingSince ?? run.updatedAt).toISOString(),
    },
    waitsOutside:
      run.state === "waiting_outside"
        ? {
            // The session's own words: shown as plain text, to the team.
            note: run.outsideNote ?? OUTSIDE.noReason,
            since: (run.outsideSince ?? run.updatedAt).toISOString(),
            tries: run.outsideTries,
          }
        : null,
    buildsOnIssue: run.buildsOn?.issue.number ?? null,
    createdAt: run.createdAt.toISOString(),
  }
}

export async function runDetail(db: Db, run: Row) {
  // Who is ahead in the same repository's line, and who is next.
  const queued = await db.fixRun.findMany({
    where: {
      repoId: run.repoId,
      state: "queued",
      waitingForId: null,
      id: { not: run.id },
    },
    orderBy: [{ createdAt: "asc" }, { number: "asc" }],
    select: { number: true },
  })
  const summary = runSummary(run)
  const { advice, note } = readCloseAdvice(run.abandonNote)
  return {
    ...summary,
    baseBranch: run.baseBranch,
    targetBranch: run.targetBranch,
    branch: run.branch,
    reads: readsOf(run.reads).map((read) => ({
      repo: read.repo,
      private: read.private,
    })),
    sessionUrl: run.sessionUrl,
    prNumber: run.prNumber,
    ciState: run.ciState,
    summary: run.summary,
    abandonNote: note,
    closeAdvice: advice,
    mergeNote: run.mergeNote,
    waitNote: run.waitNote,
    parallelFixes: run.repo.parallelFixes,
    testResult: run.testResult,
    testBranch: run.testBranch,
    testNote: run.testNote,
    blockedOn: run.blockedOn,
    // Also for runs stored before these words.
    outcome:
      summary.question && asksPerson(run)
        ? ABANDON.question[summary.question]
        : run.outcome,
    error: run.error,
    attempts: run.attempts,
    timeline: timelineOf(run).map(({ at, event, detail }) =>
      summary.question && event === ABANDON.timeline
        ? {
            at,
            event: ABANDON.asked,
            // The reason was stored ahead of the note, and said "waiting".
            detail: detail?.replace(ABANDON.storedReason, ""),
          }
        : { at, event, ...(detail ? { detail } : {}) },
    ),
    testTaskText: run.testTaskText,
    taskText: run.taskText,
    startedAt: run.startedAt?.toISOString() ?? null,
    finishedAt: run.finishedAt?.toISOString() ?? null,
    queuedNext: queued.map((row) => row.number),
  }
}
