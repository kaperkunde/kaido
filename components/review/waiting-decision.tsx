import type { z } from "zod"

import { CloseOrCancel } from "@/components/fix/close-or-cancel"
import { AskContext } from "@/components/fix/fixer-ask"
import { FixerNote } from "@/components/fix/fixer-words"
import { Pill } from "@/components/shared/pill"
import { RelativeTime } from "@/components/shared/relative-time"
import type { getIssue } from "@/lib/core/actions/review"
import { ABANDON, REPRODUCE } from "@/lib/strings/fix"
import { REVIEWER, UI } from "@/lib/strings/review"

import { FixingOff } from "./fixing-off"
import { ReviewActions } from "./review-actions"

/** What waits for a person on one issue: a suggestion or a question. */
export function WaitingDecision({
  detail: { issue, awaiting, fixRepos, readRepos },
}: {
  detail: Pick<
    z.output<typeof getIssue.output>,
    "issue" | "awaiting" | "fixRepos" | "readRepos"
  >
}) {
  if (!awaiting) return null
  const { number } = issue
  // A question that stands by itself comes first, and what explains it last.
  const ask = awaiting.question ? awaiting.ask : null
  const why = (
    <>
      <p className="break-words">{awaiting.reasoning}</p>
      <AskContext ask={ask} />
      <FixerNote
        note={awaiting.fixerNote}
        step={awaiting.fixerNoteStep}
        question={awaiting.question}
        folded={ask !== null}
      />
    </>
  )
  const waysOut = awaiting.question && awaiting.askedBy && (
    <CloseOrCancel
      number={number}
      runId={awaiting.askedBy.runId}
      advice={awaiting.closeAdvice}
    />
  )
  const waysOutLast = ask !== null && !awaiting.closeAdvice

  return (
    <section className="border-warning bg-card rounded-card flex flex-col gap-2 border p-4">
      <div>
        <h2>{awaiting.question ? ABANDON.waitingTitle : UI.waitingTitle}</h2>
        <p className="text-muted-foreground text-xs">
          {!awaiting.fixerNote && !awaiting.ask
            ? REVIEWER
            : awaiting.fixerNoteStep === "reproduce"
              ? REPRODUCE.by
              : ABANDON.by}{" "}
          · <RelativeTime date={awaiting.at} />
        </p>
      </div>
      {awaiting.label && (
        <p>
          {UI.suggests} <Pill tone="primary">{awaiting.label}</Pill>
        </p>
      )}
      {!ask && why}
      {!waysOutLast && waysOut}
      {fixRepos.length === 0 && !issue.appUndecided && (
        <FixingOff app={issue.app} name={issue.appName} />
      )}
      <ReviewActions
        number={number}
        recommended={awaiting.recommended}
        byRules={awaiting.byRules}
        question={awaiting.question}
        ask={ask}
        askedBy={awaiting.askedBy}
        recommendation={awaiting.recommendation}
        reads={awaiting.reads}
        asks={awaiting.asks}
        readRepos={readRepos}
        fixRepos={fixRepos}
      />
      {ask && why}
      {waysOutLast && waysOut}
    </section>
  )
}
