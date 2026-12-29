"use client"

import { Button } from "@kaperkunde/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@kaperkunde/ui/dialog"
import { FormError } from "@kaperkunde/ui/form-status"
import { Input, Textarea } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"
import { useId, useState } from "react"

import { setVerdictAction } from "@/lib/actions/review"
import type { Decision, Delivery } from "@/lib/core/contracts/verdict"
import type { ReadOption } from "@/lib/core/repos/reads"
import { HOLD, UI, VERDICT } from "@/lib/strings/review"

import { announce } from "@/components/shared/announcer"

import {
  choosable,
  DeliveryField,
  landsAs,
  type FixRepo,
} from "./delivery-field"
import { FixNotes } from "./fix-notes"
import { ReadsField, useReads, type SuggestedRead } from "./reads-field"
import { TARGET } from "./target"
import { useRun } from "./use-run"

const CLOSE = ["fixed", "wont_fix", "not_a_bug", "spam"] as const

/** The key of a choice in the list. */
function keyOf(decision: Decision): string {
  if (decision.kind === "fix") return `fix:${decision.repoId}`
  if (decision.kind === "close") return `close:${decision.reason}`
  return decision.kind
}

/** Screens 08c and 08d: any verdict, chosen by a person. */
export function VerdictPicker({
  number,
  fixRepos,
  suggested,
  label = UI.choose,
  held = false,
  notes,
  onNotes,
  className = TARGET,
  onApplied,
  reads: suggestedReads = [],
  readRepos = [],
}: {
  number: number
  fixRepos: FixRepo[]
  suggested?: Decision | null
  label?: string
  /** A trusted request held for a person: a fix starts as a pull request. */
  held?: boolean
  /** Notes already being written beside the picker. */
  notes?: string
  onNotes?: (notes: string) => void
  /** The trigger's, where it sits in a row of larger buttons. */
  className?: string
  onApplied?: (decision: Decision) => void
  /** What a suggested fix reads, and what else one could. */
  reads?: SuggestedRead[]
  readRepos?: ReadOption[]
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [choice, setChoice] = useState(suggested ? keyOf(suggested) : "")
  const [question, setQuestion] = useState(
    suggested?.kind === "ask" ? suggested.question : "",
  )
  const [other, setOther] = useState(
    suggested?.kind === "duplicate" ? String(suggested.duplicateOf) : "",
  )
  const [waitsFor, setWaitsFor] = useState(
    suggested?.kind === "hold" ? String(suggested.waitsFor ?? "") : "",
  )
  // Per repository, once a person has changed it.
  const [picked, setPicked] = useState<Record<string, Delivery>>({})
  const [own, setOwn] = useState("")
  const written = notes ?? own
  const write = onNotes ?? setOwn
  const { pending, error, run } = useRun()
  const reads = useReads(suggestedReads)
  const repo = fixRepos.find((row) => choice === `fix:${row.id}`)
  const lands = repo
    ? (picked[repo.id] ??
      (held && repo.delivery ? "pr" : landsAs(repo, suggested)))
    : null

  const options = [
    ...fixRepos.map((repo) => ({
      key: `fix:${repo.id}`,
      label: VERDICT.fix(repo.fullName.split("/")[1]),
    })),
    { key: "ask", label: VERDICT.ask },
    ...CLOSE.map((reason) => ({
      key: `close:${reason}`,
      label: VERDICT.close[reason],
    })),
    { key: "duplicate", label: UI.duplicateOf },
    { key: "hold", label: VERDICT.hold },
  ]

  function decision(): Decision | null {
    const [kind, value = ""] = choice.split(":")
    if (kind === "fix") {
      return {
        kind,
        repoId: value,
        ...(lands ? { delivery: lands } : {}),
        reads: reads.withReasons(),
      }
    }
    if (kind === "close") {
      return { kind, reason: value as (typeof CLOSE)[number] }
    }
    if (kind === "ask") {
      return question.trim() ? { kind, question: question.trim() } : null
    }
    if (kind === "duplicate") {
      return Number(other) > 0 ? { kind, duplicateOf: Number(other) } : null
    }
    if (kind !== "hold" || !waitsFor.trim()) {
      return kind === "hold" ? { kind } : null
    }
    return Number(waitsFor) > 0 ? { kind, waitsFor: Number(waitsFor) } : null
  }
  const chosen = decision()

  return (
    <>
      <Button
        variant="outline"
        className={className}
        onClick={() => setOpen(true)}
      >
        {label}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>
            {UI.chooseTitle} · #{number}
          </DialogTitle>
          <DialogDescription>{UI.applyHint}</DialogDescription>
          {/* The box scrolls, not the fieldset: a fieldset will not shrink. */}
          <div className="max-h-[40dvh] shrink-0 overflow-y-auto">
            <fieldset className="flex flex-col">
              <legend className="sr-only">{UI.chooseTitle}</legend>
              {options.map((option) => (
                <label
                  key={option.key}
                  className="flex min-h-11 cursor-pointer items-center gap-2 md:min-h-8"
                >
                  <input
                    type="radio"
                    name={`${id}-verdict`}
                    checked={choice === option.key}
                    onChange={() => setChoice(option.key)}
                  />
                  {option.label}
                </label>
              ))}
            </fieldset>
          </div>
          {repo && <FixNotes value={written} onChange={write} />}
          {choosable(repo) && lands && (
            <DeliveryField
              repo={repo}
              value={lands}
              onChange={(value) =>
                setPicked((current) => ({ ...current, [repo.id]: value }))
              }
              byRules={
                suggested?.kind === "fix" &&
                suggested.repoId === repo.id &&
                suggested.delivery === lands
              }
            />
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
          {choice === "ask" && (
            <Field label={UI.question} htmlFor={`${id}-question`}>
              <Textarea
                id={`${id}-question`}
                rows={3}
                maxLength={2000}
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
              />
            </Field>
          )}
          {choice === "duplicate" && (
            <Field label={UI.otherNumber} htmlFor={`${id}-other`}>
              <Input
                id={`${id}-other`}
                type="number"
                min={1}
                inputMode="numeric"
                value={other}
                onChange={(event) => setOther(event.target.value)}
              />
            </Field>
          )}
          {choice === "hold" && (
            <Field label={HOLD.label} htmlFor={`${id}-waits`} hint={HOLD.hint}>
              <Input
                id={`${id}-waits`}
                aria-describedby={`${id}-waits-hint`}
                type="number"
                min={1}
                inputMode="numeric"
                value={waitsFor}
                onChange={(event) => setWaitsFor(event.target.value)}
              />
            </Field>
          )}
          <FormError error={error} />
          <DialogFooter>
            <Button
              className={TARGET}
              disabled={pending || !chosen}
              aria-busy={pending || undefined}
              onClick={() =>
                chosen &&
                run(
                  () =>
                    setVerdictAction({
                      number,
                      decision: chosen,
                      notes: repo ? written.trim() || undefined : undefined,
                    }),
                  () => {
                    setOpen(false)
                    write("")
                    announce(UI.applied)
                    onApplied?.(chosen)
                  },
                )
              }
            >
              {pending ? UI.applying : UI.apply}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
