import { moveChoices } from "@/lib/core/issues/move"
import { openQuestion, readSaid } from "@/lib/core/fix/abandon"
import { readStored } from "@/lib/core/fix/ask"
import { findingViews, FIXER_REPORTER, nameOf } from "@/lib/core/fix/findings"
import { carriedTrust } from "@/lib/core/fix/origin"
import { questionOf } from "@/lib/core/fix/question"
import { sessionOfIssue } from "@/lib/core/fix/session-link"
import { ACTIVE_STATES } from "@/lib/core/fix/states"
import { currentId, fixRepos } from "@/lib/core/review/execute"
import { MAIN_REPORTER } from "@/lib/core/main/checks"
import { OUTAGE_REPORTER } from "@/lib/core/outages/issue"
import { reviewProgress } from "@/lib/core/review/progress"
import { readOptions, readsShown } from "@/lib/core/repos/reads"
import { stateOfIssue } from "@/lib/core/state/read"
import { trustedReports } from "@/lib/core/trust/evaluate"
import type { Db } from "@/lib/db"
import type { Verdict } from "@/lib/generated/prisma/client"
import { FINDING } from "@/lib/strings/findings"
import { MAIN } from "@/lib/strings/main"
import { OUTAGES } from "@/lib/strings/outages"
import { trustActivity, trustCopy } from "@/lib/strings/trust"

import { appChoiceOf } from "./app-choice"
import { readLeft } from "./confidential"
import {
  decisionLabel,
  labelOfDecision,
  pullHeldFor,
  readRecommended,
  shortRepo,
} from "./labels"
import { oldStatus } from "./old-status"
import { issueRow, repoNames, rowInclude } from "./query"

const REPORTS_SHOWN = 100

/** Enough to tell reporters apart without printing an address. */
function reporterName(reporter: {
  externalId: string
  forgeLogin: string | null
}): string {
  if (reporter.forgeLogin) return `@${reporter.forgeLogin}`
  if (reporter.externalId === MAIN_REPORTER) return MAIN.by
  if (reporter.externalId === OUTAGE_REPORTER) return OUTAGES.source
  if (reporter.externalId === FIXER_REPORTER) return FINDING.reporter
  if (reporter.externalId.startsWith("anon:")) return "anonymous"
  if (reporter.externalId.startsWith("email:")) {
    const address = reporter.externalId.slice("email:".length)
    return `${address.slice(0, 2)}…@${address.split("@")[1] ?? ""}`
  }
  const id = reporter.externalId
  return `reporter ${id.length > 12 ? `${id.slice(0, 8)}…` : id}`
}

async function carriesOf(db: Db, { id, orgId }: { id: string; orgId: string }) {
  const carried = await carriedTrust(db, id)
  return (
    carried && {
      names: carried.names,
      issues: await Promise.all(
        carried.issues.map((issue) => nameOf(db, issue, orgId)),
      ),
    }
  )
}

/** Long where there are many repositories, so each is given only on request. */
export const REPO_LISTS = ["moveRepos", "fixRepos", "readRepos"] as const
export type RepoList = (typeof REPO_LISTS)[number]

export async function issueDetail(
  db: Db,
  issueId: string,
  now = new Date(),
  lists: readonly RepoList[] = [],
) {
  const row = await db.issue.findUniqueOrThrow({
    where: { id: issueId },
    include: rowInclude,
  })
  const [full, reports, watchers, activity, names] = await Promise.all([
    db.issue.findUniqueOrThrow({
      where: { id: issueId },
      include: {
        duplicateOf: { select: { number: true } },
        forgeRepo: { select: { connection: { select: { provider: true } } } },
      },
    }),
    db.report.findMany({
      where: { issueId },
      orderBy: { createdAt: "asc" },
      take: REPORTS_SHOWN,
      include: {
        reporter: true,
        logs: {
          select: { id: true, name: true, bytes: true },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        },
      },
    }),
    db.watcher.groupBy({
      by: ["channel"],
      where: { issueId },
      _count: { _all: true },
    }),
    db.activityEntry.findMany({
      where: { issueId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: {
        verdict: true,
        deliveries: { include: { fixRun: { select: { number: true } } } },
      },
    }),
    repoNames(db, row.orgId),
  ])

  const numbers = new Map(
    (
      await db.issue.findMany({
        where: {
          id: {
            in: activity.flatMap((entry) =>
              [entry.verdict?.duplicateOfId, entry.verdict?.waitsForId].filter(
                (id) => id != null,
              ),
            ),
          },
        },
        select: { id: true, number: true },
      })
    ).map((other) => [other.id, other.number]),
  )
  const label = (verdict: Verdict) => {
    const main = decisionLabel({
      kind: verdict.kind,
      repo: verdict.repoId ? shortRepo(names.get(verdict.repoId) ?? "") : null,
      duplicateOf: verdict.duplicateOfId
        ? numbers.get(verdict.duplicateOfId)
        : null,
      waitsFor: verdict.waitsForId ? numbers.get(verdict.waitsForId) : null,
      waitsForPull: pullHeldFor({
        waitsForPull: verdict.waitsForPull,
        waitsForRepo: verdict.waitsForRepoId
          ? { fullName: names.get(verdict.waitsForRepoId) ?? "" }
          : null,
      }),
      closeReason: verdict.closeReason,
      delivery: verdict.delivery,
      byRules: verdict.deliveryByRules,
    })
    const recommended = readRecommended(verdict.recommended)
    const whole = recommended
      ? `${main} · suggests ${labelOfDecision(recommended, names, { withDelivery: true, byRules: !verdict.trustedName })}`
      : main
    return verdict.trustedName && verdict.reviewerSaid
      ? `${whole} · ${trustActivity.verdict(verdict.trustedName, verdict.reviewerSaid)}`
      : whole
  }
  const trusted = await trustedReports(db, row)
  const readRepos = row.appUndecided
    ? []
    : (await readOptions(db, row.orgId))(row.appId)
  const runs = await db.fixRun.findMany({
    where: { issueId },
    orderBy: [{ createdAt: "desc" }, { number: "desc" }],
    include: { verdict: { select: { source: true } } },
  })
  const tried = runs.find((run) => run.reproduceOnly || run.testResult)
  const canReproduce =
    row.kind === "bug" &&
    full.lastReviewedAt !== null &&
    row.status !== "closed" &&
    !row.appUndecided &&
    !row.confidential &&
    !runs.some((run) => ACTIVE_STATES.includes(run.state))

  const count = (channel: string) =>
    watchers.find((group) => group.channel === channel)?._count._all ?? 0
  const asked = await openQuestion(db, issueId)
  const awaiting = row.verdicts.find(
    (verdict) => verdict.state === "awaiting_review",
  )
  // The session's own words: shown as plain text, to the team.
  const asks = awaiting?.fixerNote != null && awaiting.fixerNote === asked?.note
  const said = readSaid(awaiting?.fixerNote ?? null)

  return {
    appChoice: await appChoiceOf(db, row),
    issue: {
      ...issueRow(
        row,
        names,
        await reviewProgress(db, row.orgId, now, [row.id]),
        await stateOfIssue(db, row, now),
        await oldStatus(db, [row.id]),
      ),
      id: row.id,
      appId: row.appId,
      publicSummary: full.publicSummary,
      duplicateOf: full.duplicateOf?.number ?? null,
      forgeUrl: full.forgeUrl,
      forgeProvider: full.forgeRepo?.connection.provider ?? null,
      trustedBy: trusted[0]?.name ?? null,
      sessionUrl: await sessionOfIssue(db, issueId),
      confidentialLeft: readLeft(full.confidentialLeft),
    },
    reports: reports.map((report) => ({
      id: report.id,
      channel: report.channel,
      kind: report.kind,
      trust: report.trust,
      reporter:
        report.channel === "admin" && report.adminId
          ? (report.authorLogin ?? trustCopy.admin)
          : reporterName(report.reporter),
      trusted: trusted.some((row) => row.reportId === report.id),
      postedVia: report.postedVia,
      text: report.text,
      mergeKind: report.mergeKind,
      similarity: report.similarity,
      createdAt: report.createdAt.toISOString(),
      logs: report.logs,
    })),
    watchers: {
      total: count("webhook") + count("email") + count("forge") + count("none"),
      webhook: count("webhook"),
      email: count("email"),
      forge: count("forge"),
      none: count("none"),
    },
    awaiting:
      awaiting && row.status === "waiting_review"
        ? {
            reasoning: awaiting.reasoning,
            recommendation: await currentId(db, awaiting),
            at: awaiting.createdAt.toISOString(),
            recommended: readRecommended(awaiting.recommended),
            label: verdictLabelOf(awaiting.recommended, names),
            // A trusted request's "pull request" is Kaido's own choice.
            byRules: !awaiting.trustedName,
            question: asks,
            askedBy: asks ? asked!.run : null,
            fixerNote: said.note,
            ask: readStored(awaiting.ask),
            closeAdvice:
              asked?.note === awaiting.fixerNote ? said.advice : null,
            fixerNoteStep: awaiting.fixerNoteStep,
            ...readsShown(
              awaiting,
              readRecommended(awaiting.recommended),
              readRepos,
            ),
          }
        : null,
    activity: activity.map((entry) => ({
      id: entry.id,
      type: entry.type,
      author: entry.authorName,
      body: entry.body,
      sentToCount: entry.sentToCount,
      // Which fix runs a comment for the fixer reached.
      fixer:
        entry.type === "fixer_comment"
          ? {
              sentTo: runNumbers(
                entry.deliveries,
                (row) => row.sentAt !== null,
              ),
              failed: runNumbers(entry.deliveries, (row) => row.failed),
            }
          : null,
      createdAt: entry.createdAt.toISOString(),
      verdict: entry.verdict
        ? {
            label: label(entry.verdict),
            reasoning: entry.verdict.reasoning,
            question: entry.verdict.question,
          }
        : null,
    })),
    ...(lists.includes("moveRepos") && {
      moveRepos: row.status === "closed" ? [] : await moveChoices(db, row),
    }),
    ...(lists.includes("fixRepos") && {
      fixRepos: await fixRepos(db, row.appId),
    }),
    ...(lists.includes("readRepos") && { readRepos }),
    /** The runs whose fixer told of what this issue is about. */
    filedByFixer: await findingViews(db, { issueId }),
    /** Whose approval it carries, as what a fixer filed. */
    carries: await carriesOf(db, row),
    /** What the fixer told of while it worked on this one. */
    fixerFindings: await findingViews(db, { fixRun: { issueId } }),
    /** The newest run that reproduced, or was asked to. */
    reproduction: tried
      ? {
          runId: tried.id,
          runNumber: tried.number,
          repoId: tried.repoId,
          state: tried.state,
          result: tried.testResult,
          branch: tried.testBranch,
          // The session's own words: shown as plain text, to the team.
          note: tried.testNote,
          abandonReason: tried.abandonReason,
          abandonNote: tried.abandonNote,
          question: questionOf(tried, {
            status: row.status,
            fixRuns: runs,
            activity: activity.filter(
              (entry) => entry.type === "fixer_comment",
            ),
          }),
        }
      : null,
    canReproduce,
  }
}

function runNumbers<T extends { fixRun: { number: number } }>(
  rows: T[],
  wanted: (row: T) => boolean,
): number[] {
  return rows
    .filter(wanted)
    .map((row) => row.fixRun.number)
    .sort((a, b) => a - b)
}

function verdictLabelOf(
  value: unknown,
  names: ReadonlyMap<string, string>,
): string | null {
  const decision = readRecommended(value)
  return decision ? labelOfDecision(decision, names) : null
}
