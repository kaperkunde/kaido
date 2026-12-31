import {
  isBareHold,
  type CloseReasonInput,
  type Decision,
  type VerdictInput,
} from "@/lib/core/contracts/verdict"
import { foundBy } from "@/lib/core/review/card"
import { duplicateTarget, fixRepos } from "@/lib/core/review/execute"
import { holdTarget } from "@/lib/core/review/hold"
import { withoutPulls } from "@/lib/core/review/pulls-named"
import { namesRepo } from "@/lib/core/repos/reads"
import { cannotReopen, takesReports } from "@/lib/core/review/reopen"
import { ACTIVE_STATES, FINAL_STATES } from "@/lib/core/fix/states"
import type { Db } from "@/lib/db"
import type { Issue } from "@/lib/generated/prisma/client"
import { trustActivity, trustNotes } from "@/lib/strings/trust"

import { trustedReports, type Requester } from "./evaluate"

/**
 * What a trusted request does to the reviewer's verdict. It may still ask, or
 * point to a duplicate, or wait for an issue that will be worked on or for an
 * open pull request. It may not refuse, hold or hand it off: that becomes a fix.
 * Where no fix may start, or the requester has commented since, a person
 * decides, and approving gives a pull request.
 */

export type Trusted = {
  decision: VerdictInput
  requester: Requester
  /** What the reviewer had said, for the audit trail. */
  reviewerSaid: string
}

function said(decision: VerdictInput): string {
  if (decision.kind === "close") return `close · ${decision.reason}`
  return decision.kind === "human_review" ? "human review" : decision.kind
}

/** The other issue will be worked on: it is trusted too, or being fixed. */
async function willBeDone(db: Db, target: Issue): Promise<boolean> {
  if (target.status === "closed") return false
  if (target.status === "fix_running") return true
  const running = await db.fixRun.count({
    where: {
      issueId: target.id,
      reproduceOnly: false,
      state: { in: ACTIVE_STATES },
    },
  })
  return running > 0 || (await trustedReports(db, target)).length > 0
}

/**
 * The trusted run that ended, where nothing newer was asked since: `found` is
 * the reason to close it that the fixer gave, if it found nothing to fix or
 * asked to close it.
 */
async function triedAlready(
  db: Db,
  issueId: string,
  requesters: Requester[],
): Promise<{ found: CloseReasonInput | null } | null> {
  const run = await db.fixRun.findFirst({
    where: {
      issueId,
      trustedPerson: { not: null },
      // One that asks something was tried too.
      state: { in: [...FINAL_STATES, "paused"] },
    },
    orderBy: { createdAt: "desc" },
  })
  if (!run) return null
  const newer = await db.report.count({
    where: {
      id: { in: requesters.map((row) => row.reportId) },
      createdAt: { gt: run.createdAt },
    },
  })
  if (newer > 0) return null
  return { found: foundBy(run) }
}

/** The one repository of the app that the trusted text itself names in full. */
function repoNamed(
  repos: { id: string; fullName: string }[],
  requesters: Requester[],
): string | null {
  const texts = requesters.map(({ text }) => withoutPulls(text))
  const named = repos.filter(({ fullName }) =>
    texts.some((text) => namesRepo(text, fullName)),
  )
  return named.length === 1 ? named[0]!.id : null
}

/**
 * Null for a request nobody trusted filed: the verdict stands as usual.
 * `unanswered`: the reviewer gave none, so nothing starts by itself.
 * `handedOver`: the last run ended for this fix, in another repository.
 */
export async function trustedVerdict(
  db: Db,
  issue: Issue,
  decision: VerdictInput,
  unanswered = false,
  handedOver = false,
): Promise<Trusted | null> {
  const requesters = await trustedReports(db, issue)
  const [first] = requesters
  if (!first) return null
  if (unanswered) {
    return { decision, requester: first, reviewerSaid: trustActivity.noAnswer }
  }
  const reviewerSaid = said(decision)
  const as = (next: VerdictInput) => ({
    decision: next,
    requester: first,
    reviewerSaid,
  })

  // Comments are not trusted, so what they replied is for a person to read.
  const replied = requesters.some((row) => row.replied)
  if (!replied) {
    if (decision.kind === "ask") return as(decision)
    if (decision.kind === "duplicate") {
      const into = await duplicateTarget(db, issue, decision.duplicateOf)
      // Opened again with this request in it, that one is trusted as well.
      const reopens =
        into.ok &&
        decision.reopen === true &&
        into.target.status === "closed" &&
        takesReports(issue, into.target) &&
        cannotReopen(issue, into.target) === null
      if (reopens || (into.ok && (await willBeDone(db, into.target)))) {
        return as(decision)
      }
    }
    if (decision.kind === "hold" && !isBareHold(decision)) {
      const found = await holdTarget(db, issue, decision)
      const target = found.ok ? found.target : null
      // An open pull request is work that is there already.
      if (target?.pull) return as(decision)
      if (target?.issue && (await willBeDone(db, target.issue))) {
        return as(decision)
      }
    }
  }

  const repos = await fixRepos(db, issue.appId)
  const offered = (id: string | null) =>
    repos.some((repo) => repo.id === id) ? id : null
  const suggested =
    decision.kind === "human_review" ? decision.recommended : null
  if (suggested?.kind === "fix" && !offered(suggested.repoId)) {
    // It belongs in another app's repository: only a person moves it there.
    return as({
      kind: "human_review",
      recommended: { ...suggested, delivery: "pr" },
      reasoning: decision.reasoning,
    })
  }
  const repoId =
    decision.kind === "fix"
      ? decision.repoId
      : (requesters.map((row) => offered(row.repoId)).find(Boolean) ??
        (repos.length === 1 ? repos[0]!.id : repoNamed(repos, requesters)))
  const tried = handedOver ? null : await triedAlready(db, issue.id, requesters)
  // No trusted run starts after a reply, so the run that found this did not
  // know of it: their words count for more, and the reviewer judges again.
  const disputed = replied && Boolean(tried?.found)
  // What a person is offered never merges by itself.
  const asPullRequest = (effect: Decision): Decision =>
    effect.kind === "fix" ? { ...effect, delivery: "pr" } : effect
  const toPerson = (note: string, recommended: Decision) =>
    as({
      kind: "human_review",
      recommended: asPullRequest(recommended),
      reasoning: [note, decision.reasoning].filter(Boolean).join(" "),
    })

  if (!repoId) {
    const note = replied
      ? `${trustNotes.replied} ${trustNotes.noRepo}`
      : trustNotes.noRepo
    return toPerson(
      note,
      suggested && (!disputed || suggested.kind === "fix")
        ? suggested
        : { kind: "hold" },
    )
  }
  const picked =
    decision.kind === "fix"
      ? decision.delivery
      : suggested?.kind === "fix" && suggested.repoId === repoId
        ? suggested.delivery
        : undefined
  const { reads, tools } =
    decision.kind === "fix"
      ? decision
      : suggested?.kind === "fix" && suggested.repoId === repoId
        ? suggested
        : {}
  const fix = {
    kind: "fix" as const,
    repoId,
    ...(picked ? { delivery: picked } : {}),
    ...(reads ? { reads } : {}),
    ...(tools ? { tools } : {}),
  }

  if (disputed) {
    const asksFix = decision.kind === "fix" || suggested?.kind === "fix"
    return toPerson(trustNotes.replied, asksFix ? fix : { kind: "hold" })
  }
  if (replied || tried) {
    // A second run would only find the same.
    return toPerson(
      replied ? trustNotes.replied : trustNotes.again,
      tried?.found ? { kind: "close", reason: tried.found } : fix,
    )
  }
  return as({ ...fix, reasoning: decision.reasoning })
}
