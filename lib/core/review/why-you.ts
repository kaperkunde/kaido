import { why, type WhyYou } from "@/lib/core/contracts/why-you"
import { isBareHold, type Decision } from "@/lib/core/contracts/verdict"
import { aheadFrom } from "@/lib/core/fix/origin"
import type { HeldChange } from "@/lib/core/fix/unfiled"
import { movesTo } from "@/lib/core/issues/move"
import { paths } from "@/lib/core/urls"
import type { Db } from "@/lib/db"
import type { Issue, Verdict } from "@/lib/generated/prisma/client"
import { FINDING, HANDOVER } from "@/lib/strings/findings"
import { ABANDON, REPRODUCE, SETUP } from "@/lib/strings/fix"
import { PCP } from "@/lib/strings/pcp"
import { READS } from "@/lib/strings/reads"
import {
  KEYLESS_APPROVAL,
  UI,
  UNANSWERED,
  UNTRUSTED_APPROVAL,
} from "@/lib/strings/review"
import { TRY_AGAIN } from "@/lib/strings/state"
import { confidentialCopy, trustNotes } from "@/lib/strings/trust"
import { WHY_ISSUE } from "@/lib/strings/why-you"

import { asksToFile } from "./try-again"

/**
 * Why a verdict waits for a person. What held it back wrote so in front of the
 * reasoning (`heldBack` in ./execute, `putQuestion`), in words of Kaido's own,
 * and those are known here. The rest follows from who made it and the settings.
 */

/** Kaido's words before the part that differs, which can be missing. */
const start = (words: (part: string) => string) =>
  words("\0").split("\0")[0]!.replace(/: $/, "")

const NOTES: [note: string, line: WhyYou][] = [
  [
    UNTRUSTED_APPROVAL,
    why(WHY_ISSUE.untrusted, UI.askUntrusted, paths.rules()),
  ],
  [KEYLESS_APPROVAL, why(WHY_ISSUE.keyless)],
  [FINDING.approval, why(WHY_ISSUE.finding, UI.fixFindings, paths.rules())],
  [FINDING.privateApproval, why(WHY_ISSUE.privateFinding)],
  [FINDING.origin, why(WHY_ISSUE.origin)],
  [FINDING.elsewhereApproval, why(WHY_ISSUE.aside)],
  [FINDING.elsewhereOff, why(WHY_ISSUE.aside, UI.fixFindings, paths.rules())],
  [FINDING.notThere, why(WHY_ISSUE.notThere)],
  [HANDOVER.approval, why(WHY_ISSUE.handover)],
  [READS.approval, why(WHY_ISSUE.reads)],
  [READS.named, why(WHY_ISSUE.namesRepo)],
  [PCP.named, why(WHY_ISSUE.namesTool)],
  [confidentialCopy.intoOpen, why(WHY_ISSUE.confidential)],
  [trustNotes.noRepo, why(WHY_ISSUE.noRepo)],
  [trustNotes.again, why(WHY_ISSUE.again)],
  [trustNotes.lapsed, why(WHY_ISSUE.lapsed)],
  [trustNotes.replied, why(WHY_ISSUE.replied)],
  [UNANSWERED, why(WHY_ISSUE.noAnswer)],
]

/** The same where no review made it: a fix ended, or its session asks. */
const ENDS: [note: string, line: WhyYou][] = [
  [ABANDON.review.needs_person, why(WHY_ISSUE.fixer)],
  [ABANDON.review.advises, why(WHY_ISSUE.fixerCloses)],
  [ABANDON.review.approved, why(WHY_ISSUE.approved)],
  [ABANDON.review.mainBranch, why(WHY_ISSUE.mainNoBug)],
  [ABANDON.review.trusted, why(WHY_ISSUE.trusted)],
  [ABANDON.review.comment, why(WHY_ISSUE.comment)],
  [REPRODUCE.unused, why(WHY_ISSUE.notReproduced)],
  [TRY_AGAIN.news, why(WHY_ISSUE.news)],
  [TRY_AGAIN.reopened, why(WHY_ISSUE.reopened)],
  [start(TRY_AGAIN.byHand), why(WHY_ISSUE.byHand)],
  [start(TRY_AGAIN.open), why(WHY_ISSUE.rest)],
  [start((what) => TRY_AGAIN.ended(true, what)), why(WHY_ISSUE.ended)],
  [start((what) => TRY_AGAIN.ended(false, what)), why(WHY_ISSUE.ended)],
  [start(TRY_AGAIN.branch), why(WHY_ISSUE.ended)],
]

/** `REOPEN.asks`: how the older issue was closed. */
const OLDER = /^#\d+ was (.+?), so a person decides whether it opens again\./

const noted = (notes: typeof NOTES, reasoning: string) =>
  notes.find(([note]) => reasoning.startsWith(note))?.[1]

export async function whyVerdict(
  db: Db,
  {
    issue,
    app,
    verdict,
    recommended,
    question,
    unfiled = null,
  }: {
    issue: Pick<Issue, "id" | "orgId" | "appId" | "mainBranch">
    app: { slug: string; alwaysReviewFixes: boolean }
    verdict: Pick<Verdict, "reasoning" | "reviewRunId" | "trustedName">
    recommended: Decision | null
    /** The fixer waits for the answer. */
    question: boolean
    /** What a merged fix still needs elsewhere. */
    unfiled?: Pick<HeldChange, "why"> | null
  },
): Promise<WhyYou> {
  const { reasoning, reviewRunId, trustedName } = verdict
  if (unfiled && asksToFile(verdict)) return why(unfiled.why)
  const fix = recommended?.kind === "fix" ? recommended : null
  if (fix && (await movesTo(db, issue, fix.repoId))) return why(WHY_ISSUE.move)
  if (reasoning.startsWith(FINDING.changeApproval)) {
    const ahead = fix && (await aheadFrom(db, issue.id, fix.repoId))
    return ahead
      ? why(
          WHY_ISSUE.ahead,
          SETUP.companions,
          paths.fixSetup(ahead.askers[0]!.id),
        )
      : why(WHY_ISSUE.change)
  }
  if (reasoning.startsWith(REPRODUCE.review) && fix) {
    return why(
      WHY_ISSUE.onlyReproduced,
      SETUP.onlyReproduced,
      paths.fixSetup(fix.repoId),
    )
  }
  const older = OLDER.exec(reasoning)?.[1]
  if (older) return why(WHY_ISSUE.older(older))
  const known =
    noted(NOTES, reasoning) ?? (reviewRunId ? null : noted(ENDS, reasoning))
  if (known) return known
  if (question) return why(WHY_ISSUE.fixer)
  if (issue.mainBranch && !reviewRunId && !fix) return why(WHY_ISSUE.mainOff)
  // Trust goes before it.
  if (fix && !trustedName && app.alwaysReviewFixes) {
    return why(WHY_ISSUE.always, UI.always, paths.app(app.slug, "rules"))
  }
  if (issue.mainBranch && !reviewRunId) return why(WHY_ISSUE.main)
  if (!reviewRunId) return why(WHY_ISSUE.unknown)
  return why(
    recommended && isBareHold(recommended) ? WHY_ISSUE.hold : WHY_ISSUE.triage,
  )
}
