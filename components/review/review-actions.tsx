"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Select } from "@kaperkunde/ui/input"
import { useState } from "react"

import { approveReviewAction, setVerdictAction } from "@/lib/actions/review"
import type { Decision, Delivery } from "@/lib/core/contracts/verdict"
import { COMMENTS } from "@/lib/strings/fix"
import { QUEUE, UI } from "@/lib/strings/review"

import {
  choosable,
  DeliveryField,
  landsAs,
  type FixRepo,
} from "./delivery-field"
import { FixNotes } from "./fix-notes"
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
  askedBy = null,
  recommendation,
}: {
  number: number
  /** Whether a suggested delivery came from the rules. */
  byRules?: boolean
  recommended: Decision | null
  fixRepos: FixRepo[]
  /** The fixer waits for an answer: it goes in the notes. */
  question?: boolean
  /** The run that asked: the answer goes back to its repository. */
  askedBy?: {
    repoId: string
    strategy: Delivery | "branch_only"
    /** Its session goes on with the answer. */
    resumes: boolean
  } | null
  /** Names the suggestion on screen: approving another one does nothing. */
  recommendation?: string
}) {
  const { pending, error, run } = useRun()
  const [picked, setPicked] = useState<Delivery | null>(null)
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
  // Its session waits: the answer is all it needs, in words or not.
  const resumes = question && askedHere && askedBy!.resumes
  const words = written || (resumes ? COMMENTS.goOnWords : undefined)
  const answer = !resumes ? null : written ? QUEUE.answer : COMMENTS.goOn
  return (
    <div className="flex flex-col gap-2">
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
        <FixNotes value={notes} onChange={setNotes} question={question} />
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
      {!suggested && recommended && written && (
        <p className="text-muted-foreground text-xs">
          {COMMENTS.notesNotApproved}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {recommended && (
          <Button
            className={TARGET}
            disabled={pending || Boolean(!suggested && written)}
            onClick={() =>
              run(
                () =>
                  approveReviewAction({
                    number,
                    delivery: lands ?? undefined,
                    notes: words,
                    recommendation,
                  }),
                (done) => setChanged(Boolean(done.changed)),
              )
            }
          >
            {(suggested && answer) ?? UI.approve}
          </Button>
        )}
        {!suggested && (repo || question) && fixRepos.length > 0 && (
          <Button
            variant="outline"
            className={TARGET}
            disabled={pending || !repo}
            onClick={() =>
              repo &&
              run(() =>
                setVerdictAction({
                  number,
                  decision: {
                    kind: "fix",
                    repoId: repo.id,
                    ...(lands ? { delivery: lands } : {}),
                  },
                  notes: words,
                }),
              )
            }
          >
            {answer ?? COMMENTS.sendToFix}
          </Button>
        )}
        <VerdictPicker
          number={number}
          fixRepos={fixRepos}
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
