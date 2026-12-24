"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Select, Textarea } from "@kaperkunde/ui/input"
import Link from "next/link"
import { useEffect, useId, useRef, useState, useTransition } from "react"
import type { z } from "zod"

import { CloseOrCancel } from "@/components/fix/close-or-cancel"
import { AskContext, FixerAsk, withWords } from "@/components/fix/fixer-ask"
import { FixerNote } from "@/components/fix/fixer-words"
import { Pill } from "@/components/shared/pill"
import {
  approveReviewAction,
  commentToFixerAction,
  getIssueAction,
  reopenIssueAction,
  reviewIssueAction,
  setVerdictAction,
} from "@/lib/actions/review"
import type { listReviewQueue } from "@/lib/core/actions/review"
import type { Decision } from "@/lib/core/contracts/verdict"
import {
  landing as landingOf,
  type DeliveryRepo,
} from "@/lib/core/fix/delivery"
import { paths } from "@/lib/core/urls"
import { ABANDON, COMMENTS } from "@/lib/strings/fix"
import { READS } from "@/lib/strings/reads"
import { QUEUE } from "@/lib/strings/review"

import { AppChoice } from "./app-choice"
import { FixNotes } from "./fix-notes"
import { FixingOff } from "./fixing-off"
import { Rating } from "./rating"
import { GiveButton, ReadsField, useReads } from "./reads-field"
import { TARGET } from "./target"
import { VerdictPicker } from "./verdict-picker"

export type QueueItem = z.output<typeof listReviewQueue.output>["items"][number]

/** How each repository's fixes land when a verdict does not say. */
export type RepoLanding = Record<string, DeliveryRepo>

type Lands = { kind: DeliveryRepo["strategy"]; branch: string }

/** The same choice the server makes, for the words on the card. */
function landing(item: QueueItem, repoId: string, repos: RepoLanding): Lands {
  const fix = item.recommended
  const asked = item.askedBy?.repoId === repoId ? item.askedBy : null
  // A suggestion's delivery first: a trusted request's never merges.
  const picked =
    (fix?.kind === "fix" && fix.repoId === repoId ? fix.delivery : undefined) ??
    (asked && asked.strategy !== "branch_only" ? asked.strategy : undefined)
  const setup = repos[repoId] ?? {
    strategy: "pr",
    targetBranch: null,
    rulesChooseDelivery: false,
  }
  return {
    kind: landingOf(setup, picked),
    branch: setup.targetBranch ?? "dev",
  }
}

const repoName = (item: QueueItem, repoId: string) =>
  item.fixRepos.find((row) => row.id === repoId)?.fullName.split("/")[1] ?? ""

function approveLabel(decision: Decision, lands: Lands | null): string {
  const words = QUEUE.approve
  switch (decision.kind) {
    case "fix":
      return lands?.kind === "merge_dev" ? words.merge : words.fix
    case "close":
      return words.close[decision.reason]
    case "duplicate":
      return words.duplicate(decision.duplicateOf)
    case "ask":
      return words.ask
    default:
      return words.hold
  }
}

function fixEffect(repo: string, lands: Lands): string {
  const words = QUEUE.effect
  if (lands.kind === "merge_dev") return words.merge(repo, lands.branch)
  return lands.kind === "pr" ? words.pr(repo) : words.branch(repo)
}

function effect(item: QueueItem, lands: Lands | null): string {
  const decision = item.recommended!
  const words = QUEUE.effect
  switch (decision.kind) {
    case "fix":
      return fixEffect(repoName(item, decision.repoId), lands!)
    case "close":
      return decision.reason === "spam" ? words.spam : words.close
    case "duplicate":
      return words.duplicate(decision.duplicateOf)
    case "ask":
      return words.ask
    default:
      return words.hold
  }
}

function doneWord(decision: Decision): string {
  const words = QUEUE.done
  switch (decision.kind) {
    case "fix":
    case "ask":
    case "close":
    case "duplicate":
      return words[decision.kind]
    default:
      return words.hold
  }
}

type Done = { text: string; closed?: boolean }

/**
 * Everything that waits for a person, decided where it is listed. An issue that
 * was dealt with stays as one line, so the next one moves up under the thumb.
 */
export function TriageQueue({
  items,
  total,
  repos,
}: {
  items: QueueItem[]
  total: number
  repos: RepoLanding
}) {
  const [done, setDone] = useState<Record<number, Done>>({})
  // Every card shown so far: a decided one leaves the server's list.
  const [known, setKnown] = useState<Record<number, QueueItem>>({})
  if (items.some((item) => known[item.number] !== item)) {
    setKnown({
      ...known,
      ...Object.fromEntries(items.map((item) => [item.number, item])),
    })
  }
  const waiting = new Set(items.map((item) => item.number))
  const shown = [
    ...items,
    ...Object.values(known).filter((item) => !waiting.has(item.number)),
  ].sort((a, b) => a.number - b.number)
  if (shown.length === 0) return null

  return (
    <section aria-label={QUEUE.title} className="flex flex-col gap-2">
      <h2 className="flex items-center gap-2">
        {QUEUE.title}
        {total > 0 && <Pill tone="warning">{total}</Pill>}
      </h2>
      <ul className="flex flex-col gap-2">
        {shown.map((item) => (
          <li key={item.number}>
            {waiting.has(item.number) ? (
              <Card
                // A question that arrives later picks its repository afresh.
                key={item.askedBy?.repoId ?? ""}
                item={item}
                repos={repos}
                finish={(text, closed) =>
                  setDone((all) => ({
                    ...all,
                    [item.number]: { text, closed },
                  }))
                }
              />
            ) : (
              <DoneLine
                number={item.number}
                title={item.title}
                done={done[item.number]}
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

function DoneLine({
  number,
  title,
  done,
}: {
  number: number
  title: string
  done?: Done
}) {
  const [pending, start] = useTransition()
  const [reopened, setReopened] = useState(false)
  const [error, setError] = useState<string>()
  const link = useRef<HTMLAnchorElement>(null)
  // The button just pressed is gone: keep the keyboard where the card was.
  useEffect(() => {
    if (document.activeElement === document.body) {
      link.current?.focus({ preventScroll: true })
    }
  }, [])
  return (
    <div role="status" className="text-muted-foreground px-1 text-sm">
      <div className="flex flex-wrap items-center gap-x-3">
        <Link
          ref={link}
          href={paths.issue(number)}
          className="inline-flex min-h-11 min-w-0 flex-1 items-center gap-1 md:min-h-9"
        >
          <span aria-hidden>✓</span>
          <span className="truncate">
            #{number} {title}
          </span>
        </Link>
        <span className="text-foreground font-medium">
          {reopened ? QUEUE.reopened : (done?.text ?? QUEUE.done.other)}
        </span>
        {done?.closed && !reopened && (
          <Button
            variant="ghost"
            className={TARGET}
            disabled={pending}
            onClick={() =>
              start(async () => {
                const state = await reopenIssueAction({ number })
                if (state.status === "error") setError(state.error)
                else setReopened(true)
              })
            }
          >
            {QUEUE.reopen}
          </Button>
        )}
      </div>
      <FormError error={error} />
    </div>
  )
}

type Detail = Extract<
  Awaited<ReturnType<typeof getIssueAction>>,
  { status: "ok" }
>

const BUTTON = "min-h-11 px-3 text-sm"
const WIDE = "min-h-11 flex-1 px-2 text-sm md:flex-none md:px-3"

function Card({
  item,
  repos,
  finish,
}: {
  item: QueueItem
  repos: RepoLanding
  finish: (text: string, closed?: boolean) => void
}) {
  const id = useId()
  const { number, recommended, fixRepos, appChoice } = item
  const [open, setOpen] = useState<"back" | "comment" | "fix" | null>(null)
  const [text, setText] = useState("")
  const [detail, setDetail] = useState<Detail | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [note, setNote] = useState<string>()
  const [error, setError] = useState<string>()
  const [confirming, setConfirming] = useState(false)
  // An answer goes back to the repository that asked. Where it no longer
  // allows fixing, the person chooses: no default.
  const askedHere = fixRepos.some((row) => row.id === item.askedBy?.repoId)
  const [repoId, setRepoId] = useState(() => {
    if (item.question) return askedHere ? item.askedBy!.repoId : ""
    return recommended?.kind === "fix" &&
      fixRepos.some((row) => row.id === recommended.repoId)
      ? recommended.repoId
      : ((
          fixRepos.find(
            (row) => landing(item, row.id, repos).kind !== "merge_dev",
          ) ?? fixRepos[0]
        )?.id ?? "")
  })
  const reads = useReads(item.reads)
  const [pending, start] = useTransition()
  const busy = useRef(false)

  const lands =
    recommended?.kind === "fix"
      ? landing(item, recommended.repoId, repos)
      : null
  /** The answer goes to the session that asked. */
  const resumes = askedHere && item.askedBy?.resumes === true
  const fixable = !appChoice && fixRepos.length > 0
  // Fixing was switched off since: approving would only be refused.
  const unavailable =
    recommended?.kind === "fix" &&
    !fixRepos.some((row) => row.id === recommended.repoId)
  // A question is answered, not approved.
  const approvable = unavailable || item.question ? null : recommended
  const fixesSuggested = approvable?.kind === "fix"
  // Where a fix would go: the suggested repository, or the one chosen.
  const target = approvable?.kind === "fix" ? approvable.repoId : repoId
  const notesLands = target ? landing(item, target, repos) : null

  const applied = (decision: Decision) =>
    finish(
      doneWord(decision),
      decision.kind === "close" || decision.kind === "duplicate",
    )

  /** One thing at a time, also against a second tap. */
  function act(work: () => Promise<unknown>) {
    if (busy.current) return
    busy.current = true
    setError(undefined)
    setNote(undefined)
    start(async () => {
      try {
        await work()
      } finally {
        busy.current = false
      }
    })
  }

  /** The suggestion, when it is not a fix. What was typed is kept first. */
  const approve = () =>
    act(async () => {
      if (text.trim()) {
        const saved = await commentToFixerAction({ number, text })
        if (saved.status === "error") return setError(saved.error)
        setText("")
      }
      const state = await approveReviewAction({
        number,
        recommendation: item.recommendation ?? undefined,
      })
      if (state.status === "error") return setError(state.error)
      // The list reloads with it: show that, and decide nothing.
      if ("changed" in state && state.changed) {
        setConfirming(false)
        return setError(QUEUE.changed)
      }
      finish(
        doneWord(recommended!),
        recommended!.kind === "close" || recommended!.kind === "duplicate",
      )
    })

  /**
   * A fix of the chosen repository, with what was typed. The suggested one is
   * an approval; any other is the person's own verdict.
   */
  const fix = (words = text.trim(), names = reads.names) =>
    act(async () => {
      const choosable = fixRepos.find((row) => row.id === target)?.delivery
      const lands = notesLands!.kind
      const notes = words || undefined
      const suggested = fixesSuggested
      const state = suggested
        ? await approveReviewAction({
            number,
            delivery:
              (choosable || item.askedBy?.repoId === target) &&
              lands !== "branch_only"
                ? lands
                : undefined,
            reads: names,
            notes,
            recommendation: item.recommendation ?? undefined,
          })
        : await setVerdictAction({
            number,
            decision: {
              kind: "fix",
              repoId: target,
              ...(lands !== "branch_only" && { delivery: lands }),
              ...(item.question && { reads: reads.withReasons(names) }),
            },
            notes,
          })
      if (state.status === "error") return setError(state.error)
      if ("changed" in state && state.changed) {
        setConfirming(false)
        return setError(QUEUE.changed)
      }
      finish(resumes ? QUEUE.done.answer : QUEUE.done.fix)
    })

  /**
   * A comment the AI issue reviewer and the fixer read. Beside a question it
   * is no answer: that has a button of its own.
   */
  const comment = () =>
    act(async () => {
      const state = await commentToFixerAction({
        number,
        text,
        saveOnly: item.question,
      })
      if (state.status === "error") return setError(state.error)
      setText("")
      setOpen(null)
      setNote(QUEUE.saved)
    })

  const sendBack = () =>
    act(async () => {
      if (text.trim()) {
        const saved = await commentToFixerAction({
          number,
          text,
          saveOnly: true,
        })
        if (saved.status === "error") return setError(saved.error)
        setText("")
      }
      const state = await reviewIssueAction({ number })
      if (state.status === "error") return setError(state.error)
      setOpen(null)
      setNote(QUEUE.reviewed)
      finish(QUEUE.reviewed)
    })

  function toggle() {
    setExpanded(!expanded)
    if (expanded || detail) return
    start(async () => {
      const state = await getIssueAction({ number })
      if (state.status === "ok") setDetail(state)
      else if (state.status === "error") setError(state.error)
    })
  }

  /** A merge is pressed twice, but not again for a run that goes on. */
  const fixMerging = () =>
    notesLands?.kind === "merge_dev" && !resumes ? setConfirming(true) : fix()

  /** The fixer's question, where it stands apart from its note. */
  const ask = item.question ? item.ask : null
  const offered = ask !== null && ask.answers.length > 0
  function answer(words: string) {
    const said = withWords(words, text)
    if (notesLands?.kind !== "merge_dev" || resumes) return fix(said)
    setText(said)
    setConfirming(true)
  }

  // Fix is on the card whatever is suggested.
  const otherFix = fixable && !item.question && approvable?.kind !== "fix"

  /** One tap: what the fixer asks for, and the answer that it is there. */
  const asked = item.asks.map((read) => read.repo)
  function give() {
    const names = [...new Set([...reads.names, ...asked])]
    const words = text.trim() || READS.given(asked)
    if (notesLands?.kind !== "merge_dev") return fix(words, names)
    reads.set(names)
    setText(words)
    setConfirming(true)
  }
  const fixed = fixRepos.find((row) => row.id === target)
  const readsField = (fixesSuggested || (item.question && fixable)) && (
    <ReadsField
      suggested={[
        ...item.reads,
        ...item.asks.filter((read) => reads.names.includes(read.repo)),
      ]}
      fixed={fixed}
      value={reads.names}
      onChange={reads.set}
    />
  )

  const repoSelect = (fixRepos.length > 1 || (item.question && !askedHere)) && (
    <label className="flex flex-col gap-1 text-xs font-semibold">
      {QUEUE.repo}
      <Select
        value={repoId}
        className={TARGET}
        onChange={(event) => {
          setRepoId(event.target.value)
          setConfirming(false)
        }}
      >
        {!repoId && <option value="">{QUEUE.chooseRepo}</option>}
        {fixRepos.map((repo) => (
          <option key={repo.id} value={repo.id}>
            {repo.fullName}
          </option>
        ))}
      </Select>
    </label>
  )

  const reasoning = appChoice?.reason ?? item.verdict?.reasoning
  // Beside a question the box is already there: the button only saves.
  const saves = (which: "back" | "comment") =>
    which === "comment" && item.question

  const toggles = (which: "back" | "comment") => (
    <Button
      variant="outline"
      size="lg"
      className={WIDE}
      aria-expanded={saves(which) ? undefined : open === which}
      aria-controls={saves(which) ? undefined : `${id}-${which}`}
      disabled={saves(which) && (pending || !text.trim())}
      onClick={() => {
        if (saves(which)) return comment()
        setOpen(open === which ? null : which)
        setConfirming(false)
      }}
    >
      {which === "back"
        ? QUEUE.sendBack
        : item.question
          ? QUEUE.saveOnly
          : QUEUE.comment}
    </Button>
  )

  /** What explains it: below a question that stands by itself. */
  const why = (
    <>
      {reasoning && (
        <p className={expanded ? "break-words" : "line-clamp-3 break-words"}>
          {reasoning}
        </p>
      )}
      <AskContext ask={ask} />
      {item.fixerNote && (
        <div className={expanded || item.question ? "" : "line-clamp-4"}>
          <FixerNote
            note={item.fixerNote}
            step={item.fixerNoteStep}
            question={item.question}
            folded={ask !== null}
          />
        </div>
      )}
      <Button
        variant="link"
        className="min-h-11 self-start px-0 md:min-h-8"
        aria-expanded={expanded}
        onClick={toggle}
      >
        {expanded ? QUEUE.less : QUEUE.why}
      </Button>
      {expanded && (
        <div className="flex flex-col gap-2">
          {!detail && <p className="text-muted-foreground">{QUEUE.loading}</p>}
          {detail?.reports.map((report) => (
            <div key={report.id} className="bg-muted rounded-lg p-3">
              <p className="text-muted-foreground text-xs">
                {QUEUE.report(report.reporter)}
              </p>
              {/* Untrusted: plain text only. */}
              <p className="break-words whitespace-pre-wrap">{report.text}</p>
            </div>
          ))}
        </div>
      )}
    </>
  )
  const waysOut = item.question && item.askedBy && (
    <CloseOrCancel
      number={number}
      runId={item.askedBy.runId}
      advice={item.closeAdvice}
      onDone={(how) =>
        how === "closed"
          ? finish(QUEUE.done.close, true)
          : finish(ABANDON.cancelled)
      }
    />
  )
  const waysOutLast = ask !== null && !item.closeAdvice

  return (
    <article
      aria-busy={pending}
      aria-labelledby={`${id}-title`}
      className="border-border bg-card rounded-card flex flex-col gap-2 border p-4"
    >
      <div>
        <h3 id={`${id}-title`} className="font-semibold break-words">
          <Link
            href={paths.issue(number)}
            className="flex min-h-11 items-center hover:underline md:min-h-0"
          >
            #{number} {item.title}
          </Link>
        </h3>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 text-xs">
          <span>{item.appName}</span>
          <Rating
            number={number}
            kind={item.kind}
            severity={item.severity}
            kindByHand={item.kindByHand}
            severityByHand={item.severityByHand}
          />
        </div>
      </div>
      {ask && !confirming && (
        <FixerAsk
          ask={ask}
          disabled={pending || !fixable || !repoId}
          onAnswer={answer}
        />
      )}
      {!ask && why}

      {!appChoice && fixRepos.length === 0 && (
        <FixingOff app={item.app} name={item.appName} />
      )}
      {unavailable && fixable && (
        <p className="text-sm font-medium">{QUEUE.unavailable}</p>
      )}
      {approvable && (
        <div className="text-sm font-medium break-words">
          <p>{effect(item, lands)}</p>
          {approvable.kind === "ask" && <p>“{approvable.question}”</p>}
        </div>
      )}
      {!item.question && readsField}
      {!recommended && !appChoice && !item.question && (
        <p className="text-muted-foreground text-sm">{QUEUE.noSuggestion}</p>
      )}
      {appChoice && (
        <AppChoice
          number={number}
          suggested={appChoice.suggested}
          apps={appChoice.apps}
        />
      )}

      {!waysOutLast && waysOut}
      {item.question && fixable && (
        <div className="flex flex-col gap-2">
          <FixNotes
            value={text}
            onChange={setText}
            question
            offered={offered}
          />
          {askedHere ? (
            <p className="text-muted-foreground text-xs">
              {QUEUE.askedIn(
                fixRepos.find((row) => row.id === repoId)!.fullName,
              )}
            </p>
          ) : (
            <>
              <p className="text-sm">{QUEUE.askedGone}</p>
              {repoSelect}
            </>
          )}
          {notesLands && (
            <p className="text-sm font-medium">
              {fixEffect(repoName(item, repoId), notesLands)}
            </p>
          )}
          {readsField}
          {asked.length > 0 && !confirming && (
            <GiveButton
              asks={item.asks}
              fixed={fixed}
              disabled={pending || !repoId}
              onClick={give}
            />
          )}
        </div>
      )}

      {confirming ? (
        <div className="flex flex-wrap gap-2">
          <Button
            size="lg"
            className={BUTTON}
            disabled={pending}
            onClick={() => fix()}
          >
            {QUEUE.confirmMerge(notesLands!.branch)}
          </Button>
          <Button
            variant="outline"
            size="lg"
            className={BUTTON}
            onClick={() => setConfirming(false)}
          >
            {QUEUE.cancel}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {!appChoice && (
            <div className="flex gap-1.5">
              {item.question ? (
                fixable && (
                  <>
                    <Button
                      size="lg"
                      className={WIDE}
                      disabled={pending || !text.trim() || !repoId}
                      onClick={fixMerging}
                    >
                      {QUEUE.answer}
                    </Button>
                    {resumes && !offered && !text.trim() && (
                      <Button
                        variant="outline"
                        size="lg"
                        className={WIDE}
                        disabled={pending}
                        onClick={() => fix(COMMENTS.goOnWords)}
                      >
                        {COMMENTS.goOn}
                      </Button>
                    )}
                  </>
                )
              ) : approvable ? (
                <Button
                  size="lg"
                  className={WIDE}
                  disabled={pending}
                  onClick={fixesSuggested ? fixMerging : approve}
                >
                  {approveLabel(approvable, lands)}
                </Button>
              ) : (
                <VerdictPicker
                  number={number}
                  fixRepos={fixRepos}
                  readRepos={item.readRepos}
                  reads={item.reads}
                  label={QUEUE.decide}
                  className={WIDE}
                  notes={text}
                  onNotes={setText}
                  onApplied={applied}
                />
              )}
              {otherFix && (
                <Button
                  variant="outline"
                  size="lg"
                  className={WIDE}
                  disabled={pending}
                  // Several repositories: say which first.
                  aria-expanded={
                    fixRepos.length > 1 ? open === "fix" : undefined
                  }
                  onClick={() =>
                    fixRepos.length > 1
                      ? setOpen(open === "fix" ? null : "fix")
                      : fixMerging()
                  }
                >
                  {QUEUE.approve.fix}
                </Button>
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-1.5">
            {!appChoice && toggles("back")}
            {toggles("comment")}
            {!appChoice && (approvable || item.question) && (
              <VerdictPicker
                number={number}
                fixRepos={fixRepos}
                readRepos={item.readRepos}
                reads={item.reads}
                suggested={recommended}
                label={QUEUE.otherDecision}
                className={WIDE}
                held={item.verdict?.deliveryByRules === false}
                notes={text}
                onNotes={setText}
                onApplied={applied}
              />
            )}
          </div>
        </div>
      )}

      {open === "fix" && otherFix && !confirming && (
        <div className="flex flex-col gap-2">
          {repoSelect}
          <FixNotes value={text} onChange={setText} />
          {notesLands && (
            <p className="text-sm font-medium">
              {fixEffect(repoName(item, repoId), notesLands)}
            </p>
          )}
          <Button
            size="lg"
            className={`${BUTTON} self-start`}
            disabled={pending || !repoId}
            // This press is the confirmation a merge asks for.
            onClick={() => fix()}
          >
            {notesLands?.kind === "merge_dev"
              ? QUEUE.confirmMerge(notesLands.branch)
              : QUEUE.approve.fix}
          </Button>
        </div>
      )}

      {open && open !== "fix" && (
        <form
          id={`${id}-${open}`}
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (open === "back") sendBack()
            else comment()
          }}
        >
          <Textarea
            key={open}
            autoFocus
            rows={3}
            maxLength={4000}
            required={open === "comment"}
            className="h-auto"
            aria-label={open === "back" ? QUEUE.wrong : QUEUE.words}
            placeholder={open === "back" ? QUEUE.wrong : QUEUE.words}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setOpen(null)
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.currentTarget.form?.requestSubmit()
              }
            }}
          />
          <p className="text-muted-foreground text-xs">{QUEUE.commentHint}</p>
          {(otherFix || fixesSuggested) && text.trim() && (
            <p className="text-xs font-medium">{QUEUE.goesWithFix}</p>
          )}
          <Button
            type="submit"
            variant="outline"
            size="lg"
            className={`${BUTTON} self-start`}
            disabled={pending}
          >
            {open === "back" ? QUEUE.sendReview : QUEUE.save}
          </Button>
        </form>
      )}

      {ask && why}
      {waysOutLast && waysOut}
      <div role="status" className="text-success text-sm">
        {note}
      </div>
      <FormError error={error} />
    </article>
  )
}
