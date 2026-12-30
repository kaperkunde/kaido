import { readsOf } from "@/lib/core/repos/reads"
import type { Db } from "@/lib/db"
import type { Prisma } from "@/lib/generated/prisma/client"

import { ABANDON } from "@/lib/strings/fix"

import { readSaid } from "./abandon"
import { findingViews } from "./findings"
import {
  machineView,
  waitsForMachine,
  waitsForPermission,
} from "./free-machine"
import { outsideView } from "./outside"
import { askedPermission } from "./permission"
import { ranOnView } from "./ran-on"
import { questionOf, questionSelect } from "./question"
import { packageWaitedFor } from "./release"
import { asksPerson, CI, NOT_WAITING } from "./states"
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
  waitingForIssue: {
    select: {
      number: true,
      orgId: true,
      status: true,
      org: { select: { slug: true } },
    },
  },
  buildsOn: { select: { issue: { select: { number: true } } } },
} satisfies Prisma.FixRunInclude

/** An issue a run waits for, which can be in another organization. */
export const issueWaitedFor = (
  issue: { number: number; orgId: string; org: { slug: string } },
  orgId: string,
) => ({
  number: issue.number,
  organization: issue.orgId === orgId ? null : issue.org.slug,
})

type Row = Prisma.FixRunGetPayload<{ include: typeof runInclude }>

export function runSummary(run: Row) {
  return {
    ranOn: ranOnView(run),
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
    waitingForIssue:
      run.waitingForIssue && issueWaitedFor(run.waitingForIssue, run.orgId),
    waitingForPackage: packageWaitedFor(run),
    waitingForPull:
      run.waitingForPull === null
        ? null
        : {
            number: run.waitingForPull,
            since: (run.waitingSince ?? run.updatedAt).toISOString(),
          },
    waitingForTools: run.waitingForTools
      ? { since: (run.waitingSince ?? run.updatedAt).toISOString() }
      : null,
    waitsOutside:
      run.state === "waiting_outside"
        ? // The session's own words: shown as plain text, to the team.
          outsideView(run)
        : null,
    waitsForMachine: waitsForMachine(run) ? machineView(run) : null,
    waitsForPermission: waitsForPermission(run),
    waitsForTurn: run.state === "pr_for_human" && run.ciState === CI.turn,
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
      ...NOT_WAITING,
      id: { not: run.id },
    },
    orderBy: [{ createdAt: "asc" }, { number: "asc" }],
    select: { number: true },
  })
  const summary = runSummary(run)
  const { advice, draft, note } = readSaid(run.abandonNote)
  const waited = readSaid(run.waitNote)
  return {
    ...summary,
    issueClosed: run.issue.status === "closed",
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
    // Also one that is not complete: it is a record here, not a card.
    ask: draft.question ? draft : null,
    closeAdvice: advice,
    mergeNote: run.mergeNote,
    // It may have asked before it could wait for an issue.
    waitNote:
      [waited.note, waited.draft.question].filter(Boolean).join("\n") || null,
    findings: await findingViews(db, { fixRunId: run.id }),
    parallelFixes: run.repo.parallelFixes,
    testResult: run.testResult,
    testBranch: run.testBranch,
    testNote: run.testNote,
    blockedOn: run.blockedOn,
    permission: askedPermission(run),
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
