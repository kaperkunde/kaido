"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Select } from "@kaperkunde/ui/input"
import { useState } from "react"

import { FixerAsk, withWords } from "@/components/fix/fixer-ask"
import { approveReviewAction, setVerdictAction } from "@/lib/actions/review"
import type { Decision, Delivery } from "@/lib/core/contracts/verdict"
import type { FixerAsk as Ask } from "@/lib/core/fix/ask"
import type { ReadOption } from "@/lib/core/repos/reads"
import { COMMENTS } from "@/lib/strings/fix"
import { READS } from "@/lib/strings/reads"
import { QUEUE, UI } from "@/lib/strings/review"

import {
  choosable,
  DeliveryField,
  landsAs,
  type FixRepo,
} from "./delivery-field"
import { FixNotes } from "./fix-notes"
import {
  GiveButton,
  ReadsField,
  useReads,
  type SuggestedRead,
} from "./reads-field"
import { TARGET } from "./target"
import { useRun } from "./use-run"
import { VerdictPicker } from "./verdict-picker"

/** Approve the suggestion, or choose another. */
export function ReviewActions({
  number,
  recommended,
  fixRepos,
  byRules = true,
  question = false,
  ask = null,
  askedBy = null,
  recommendation,
  reads: suggestedReads = [],
  asks = [],
  readRepos = [],
}: {
  number: number
  /** Whether a suggested delivery came from the rules. */
  byRules?: boolean
  recommended: Decision | null
  fixRepos: FixRepo[]
  /** The fixer waits for an answer: it goes in the notes. */
  question?: boolean
  /** That question, where it stands apart from the note. */
  ask?: Ask | null
  /** The run that asked: the answer goes back to its repository. */
  askedBy?: {
    repoId: string
    strategy: Delivery | "branch_only"
    /** Its session goes on with the answer. */
    resumes: boolean
  } | null
  /** Names the suggestion on screen: approving another one does nothing. */
  recommendation?: string
  /** What the suggested fix, or the run that asked, reads. */
  reads?: SuggestedRead[]
  /** What the fixer asks to read as well. */
  asks?: SuggestedRead[]
  readRepos?: ReadOption[]
}) {
  const { pending, error, run } = useRun()
  const [picked, setPicked] = useState<Delivery | null>(null)
  const reads = useReads(suggestedReads)
  const [notes, setNotes] = useState("")
  const [changed, setChanged] = useState(false)
  const askedHere = fixRepos.some((row) => row.id === askedBy?.repoId)
  // Where the asking repository no longer allows fixing, the person chooses.
  const [repoId, setRepoId] = useState(
    question ? (askedHere ? askedBy!.repoId : "") : (fixRepos[0]?.id ?? ""),
  )
  const suggested = fixRepos.find(
    (row) => recommended?.kind === "fix" && row.id === recommended.repoId,
  )
  // Where the notes go: the suggested fix, or one chosen over the suggestion.
  const repo = suggested ?? fixRepos.find((row) => row.id === repoId)
  const asked =
    askedBy && repo?.id === askedBy.repoId && askedBy.strategy !== "branch_only"
      ? askedBy.strategy
      : null
  const lands =
    picked ??
    (!suggested && asked
      ? asked
      : !suggested && !byRules && repo?.delivery
        ? "pr"
        : landsAs(repo, recommended))
  const written = notes.trim()
  const offered = ask !== null && ask.answers.length > 0
  // Its session waits: the answer is all it needs, in words or not.
  const resumes = question && askedHere && askedBy!.resumes
  const words =
    written || (resumes && !offered ? COMMENTS.goOnWords : undefined)
  const answer = !resumes
    ? null
    : written || offered
      ? QUEUE.answer
      : COMMENTS.goOn
  // One of the answers offered, or another in words.
  const unanswered = resumes && offered && !written
  const approve = (said = words, names = reads.names) =>
    run(
      () =>
        approveReviewAction({
          number,
          delivery: lands ?? undefined,
          reads: recommended?.kind === "fix" ? names : undefined,
          notes: said || undefined,
          recommendation,
        }),
      (done) => setChanged(Boolean(done.changed)),
    )
  const sendToFix = (said = words, names = reads.names) =>
    repo &&
    run(() =>
      setVerdictAction({
        number,
        decision: {
          kind: "fix",
          repoId: repo.id,
          ...(lands ? { delivery: lands } : {}),
          reads: reads.withReasons(names),
        },
        notes: said || undefined,
      }),
    )
  /** One tap: what the fixer asks for, and the answer that it is there. */
  function give() {
    const names = asks.map((read) => read.repo)
    const said = written || READS.given(names)
    const all = [...new Set([...reads.names, ...names])]
    if (suggested) approve(said, all)
    else sendToFix(said, all)
  }
  return (
    <div className="flex flex-col gap-2">
      {ask && (
        <FixerAsk
          ask={ask}
          disabled={pending || !repo}
          onAnswer={(answer) => {
            const said = withWords(answer, written)
            if (suggested) approve(said)
            else sendToFix(said)
          }}
        />
      )}
      {question && askedHere && (
        <p className="text-muted-foreground text-xs">
          {QUEUE.askedIn(
            fixRepos.find((row) => row.id === askedBy!.repoId)!.fullName,
          )}
        </p>
      )}
      {question && !askedHere && fixRepos.length > 0 && (
        <p className="text-sm">{QUEUE.askedGone}</p>
      )}
      {!suggested && !askedHere && (question || fixRepos.length > 1) && (
        <label className="flex flex-col gap-1 text-xs font-semibold">
          {COMMENTS.fixRepository}
          <Select
            value={repoId}
            className="min-h-11 md:min-h-9 md:w-auto"
            onChange={(event) => {
              setRepoId(event.target.value)
              setPicked(null)
            }}
          >
            {!repoId && <option value="">{QUEUE.chooseRepo}</option>}
            {fixRepos.map((row) => (
              <option key={row.id} value={row.id}>
                {row.fullName}
              </option>
            ))}
          </Select>
        </label>
      )}
      {(repo || (question && fixRepos.length > 0)) && (
        <FixNotes
          value={notes}
          onChange={setNotes}
          question={question}
          offered={offered}
        />
      )}
      {choosable(repo) && lands && (
        <div className="max-w-xs">
          <DeliveryField
            repo={repo}
            value={lands}
            onChange={setPicked}
            byRules={
              byRules &&
              recommended?.kind === "fix" &&
              recommended.delivery === lands
            }
          />
        </div>
      )}
      {repo && (
        <ReadsField
          suggested={suggestedReads}
          options={readRepos}
          fixed={repo}
          value={reads.names}
          onChange={reads.set}
        />
      )}
      {question && asks.length > 0 && (
        <GiveButton
          asks={asks}
          fixed={repo}
          disabled={pending || !repo}
          onClick={give}
        />
      )}
      {!suggested && recommended && written && (
        <p className="text-muted-foreground text-xs">
          {COMMENTS.notesNotApproved}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {recommended && (
          <Button
            className={TARGET}
            disabled={pending || Boolean(suggested ? unanswered : written)}
            onClick={() => approve()}
          >
            {(suggested && answer) ?? UI.approve}
          </Button>
        )}
        {!suggested && (repo || question) && fixRepos.length > 0 && (
          <Button
            variant="outline"
            className={TARGET}
            disabled={pending || !repo || unanswered}
            onClick={() => sendToFix()}
          >
            {answer ?? COMMENTS.sendToFix}
          </Button>
        )}
        <VerdictPicker
          number={number}
          fixRepos={fixRepos}
          readRepos={readRepos}
          reads={suggestedReads}
          suggested={recommended}
          held={!byRules}
          notes={notes}
          onNotes={setNotes}
        />
      </div>
      <FormError error={changed ? QUEUE.changed : error} />
    </div>
  )
}
