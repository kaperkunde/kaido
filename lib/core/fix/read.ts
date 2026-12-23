import type { Db } from "@/lib/db"
import type { Prisma } from "@/lib/generated/prisma/client"

import { ABANDON } from "@/lib/strings/fix"

import { timelineOf } from "./store"

/** Fix runs as the screens and agents see them. */

export const runInclude = {
  issue: {
    select: {
      number: true,
      title: true,
      app: { select: { slug: true, name: true } },
    },
  },
  repo: { select: { id: true, fullName: true } },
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
    createdAt: run.createdAt.toISOString(),
  }
}

export async function runDetail(db: Db, run: Row) {
  // Who is ahead in the same repository's line, and who is next.
  const queued = await db.fixRun.findMany({
    where: { repoId: run.repoId, state: "queued", id: { not: run.id } },
    orderBy: [{ createdAt: "asc" }, { number: "asc" }],
    select: { number: true },
  })
  return {
    ...runSummary(run),
    baseBranch: run.baseBranch,
    targetBranch: run.targetBranch,
    branch: run.branch,
    sessionUrl: run.sessionUrl,
    prNumber: run.prNumber,
    ciState: run.ciState,
    summary: run.summary,
    abandonNote: run.abandonNote,
    mergeNote: run.mergeNote,
    testResult: run.testResult,
    testBranch: run.testBranch,
    testNote: run.testNote,
    blockedOn: run.blockedOn,
    // Also for runs stored before these words.
    outcome:
      run.abandonReason === "needs_person" ? ABANDON.waiting : run.outcome,
    error: run.error,
    attempts: run.attempts,
    timeline: timelineOf(run).map((entry) =>
      run.abandonReason === "needs_person" && entry.event === ABANDON.timeline
        ? { ...entry, event: ABANDON.asked }
        : entry,
    ),
    testTaskText: run.testTaskText,
    taskText: run.taskText,
    startedAt: run.startedAt?.toISOString() ?? null,
    finishedAt: run.finishedAt?.toISOString() ?? null,
    queuedNext: queued.map((row) => row.number),
  }
}
