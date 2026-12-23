"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Select, Textarea } from "@kaperkunde/ui/input"
import Link from "next/link"
import { useEffect, useId, useRef, useState, useTransition } from "react"
import type { z } from "zod"

import { FixerNote } from "@/components/fix/fixer-words"
import { Pill } from "@/components/shared/pill"
import { SeverityBadge } from "@/components/shared/severity-badge"
import {
  approveReviewAction,
  commentToFixerAction,
  getIssueAction,
  reopenIssueAction,
  reviewIssueAction,
  setVerdictAction,
} from "@/lib/actions/review"
import type { listReviewQueue } from "@/lib/core/actions/review"
import type { Decision, Delivery } from "@/lib/core/contracts/verdict"
import {
  landing as landingOf,
  type DeliveryRepo,
} from "@/lib/core/fix/delivery"
import { paths } from "@/lib/core/urls"
import { QUEUE, TRIAGE, UI } from "@/lib/strings/review"

import { AppChoice } from "./app-choice"
import { FixNotes } from "./fix-notes"
import { TARGET } from "./target"
import { TriageForm } from "./triage-form"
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
        <Pill tone={total ? "warning" : "success"}>{total}</Pill>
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
  const [open, setOpen] = useState<"back" | "comment" | null>(null)
  const [text, setText] = useState("")
  const [detail, setDetail] = useState<Detail | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [note, setNote] = useState<string>()
  const [error, setError] = useState<string>()
  const [confirming, setConfirming] = useState<"approve" | "notes" | null>(null)
  // An answer goes back to the repository that asked. Where it no longer
  // allows fixing, the person chooses: no default.
  const askedHere = fixRepos.some((row) => row.id === item.askedBy?.repoId)
  const [repoId, setRepoId] = useState(() => {
    if (item.question) return askedHere ? item.askedBy!.repoId : ""
    return recommended?.kind === "fix"
      ? recommended.repoId
      : ((
          fixRepos.find(
            (row) => landing(item, row.id, repos).kind !== "merge_dev",
          ) ?? fixRepos[0]
        )?.id ?? "")
  })
  const [pending, start] = useTransition()
  const busy = useRef(false)

  const lands =
    recommended?.kind === "fix"
      ? landing(item, recommended.repoId, repos)
      : null
  const notesLands = repoId ? landing(item, repoId, repos) : null
  const merges = lands?.kind === "merge_dev"
  const fixable = !appChoice && fixRepos.length > 0
  // Fixing was switched off since: approving would only be refused.
  const unavailable =
    recommended?.kind === "fix" &&
    !fixRepos.some((row) => row.id === recommended.repoId)
  // A question is answered, not approved.
  const approvable = unavailable || item.question ? null : recommended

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

  const approve = () =>
    act(async () => {
      const choosable = fixRepos.find(
        (row) => recommended?.kind === "fix" && row.id === recommended.repoId,
      )?.delivery
      const state = await approveReviewAction({
        number,
        delivery: choosable ? (lands!.kind as Delivery) : undefined,
        recommendation: item.recommendation ?? undefined,
      })
      if (state.status === "error") return setError(state.error)
      // The list reloads with it: show that, and decide nothing.
      if ("changed" in state && state.changed) {
        setConfirming(null)
        return setError(QUEUE.changed)
      }
      finish(
        doneWord(recommended!),
        recommended!.kind === "close" || recommended!.kind === "duplicate",
      )
    })

  /** The fix that is suggested takes the notes with its approval. */
  const fixWithNotes = () =>
    act(async () => {
      const choosable = fixRepos.find((row) => row.id === repoId)?.delivery
      const delivery =
        (choosable || item.askedBy?.repoId === repoId) &&
        notesLands!.kind !== "branch_only"
          ? notesLands!.kind
          : undefined
      const notes = text.trim() || undefined
      const suggested =
        recommended?.kind === "fix" && recommended.repoId === repoId
      const state = suggested
        ? await approveReviewAction({
            number,
            delivery,
            notes,
            recommendation: item.recommendation ?? undefined,
          })
        : await setVerdictAction({
            number,
            decision: { kind: "fix", repoId, ...(delivery && { delivery }) },
            notes,
          })
      if (state.status === "error") return setError(state.error)
      if ("changed" in state && state.changed) {
        setConfirming(null)
        return setError(QUEUE.changed)
      }
      finish(QUEUE.done.fix)
    })

  /** A comment the AI issue reviewer and the fixer read. */
  const comment = () =>
    act(async () => {
      const state = await commentToFixerAction({ number, text })
      if (state.status === "error") return setError(state.error)
      setText("")
      setOpen(null)
      setNote(QUEUE.saved)
    })

  const sendBack = () =>
    act(async () => {
      if (text.trim()) {
        const saved = await commentToFixerAction({ number, text })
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

  /** A merge is pressed twice. */
  const fixMerging = () =>
    notesLands?.kind === "merge_dev" && confirming !== "notes"
      ? setConfirming("notes")
      : fixWithNotes()

  const repoSelect = (fixRepos.length > 1 || (item.question && !askedHere)) && (
    <label className="flex flex-col gap-1 text-xs font-semibold">
      {QUEUE.repo}
      <Select
        value={repoId}
        className={TARGET}
        onChange={(event) => {
          setRepoId(event.target.value)
          setConfirming(null)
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
      className={BUTTON}
      aria-expanded={saves(which) ? undefined : open === which}
      aria-controls={saves(which) ? undefined : `${id}-${which}`}
      disabled={saves(which) && (pending || !text.trim())}
      onClick={() => {
        if (saves(which)) return comment()
        setOpen(open === which ? null : which)
        setConfirming(null)
      }}
    >
      {which === "back"
        ? QUEUE.sendBack
        : item.question
          ? QUEUE.saveOnly
          : QUEUE.comment}
    </Button>
  )

  return (
    <article
      aria-busy={pending}
      aria-labelledby={`${id}-title`}
      className="border-border bg-card rounded-card flex flex-col gap-2 border p-4"
    >
      <div>
        <h3 id={`${id}-title`} className="font-semibold break-words">
          #{number} {item.title}
        </h3>
        <p className="text-muted-foreground flex flex-wrap items-center gap-2 text-xs">
          <span>{item.appName}</span>
          {item.kind && <span>{TRIAGE.kinds[item.kind]}</span>}
          <SeverityBadge severity={item.severity} />
        </p>
      </div>
      {reasoning && (
        <p className={expanded ? "break-words" : "line-clamp-3 break-words"}>
          {reasoning}
        </p>
      )}
      {item.fixerNote && (
        <div className={expanded || item.question ? "" : "line-clamp-4"}>
          <FixerNote
            note={item.fixerNote}
            step={item.fixerNoteStep}
            question={item.question}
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

      {unavailable && (
        <p className="text-sm font-medium">{QUEUE.unavailable}</p>
      )}
      {approvable && (
        <div className="text-sm font-medium break-words">
          <p>{effect(item, lands)}</p>
          {approvable.kind === "ask" && <p>“{approvable.question}”</p>}
        </div>
      )}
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

      {item.question && fixable && (
        <div className="flex flex-col gap-2">
          <FixNotes value={text} onChange={setText} question />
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
        </div>
      )}

      {confirming === "approve" ? (
        <div className="flex flex-wrap gap-2">
          <Button
            size="lg"
            className={BUTTON}
            disabled={pending}
            onClick={approve}
          >
            {QUEUE.confirmMerge(lands!.branch)}
          </Button>
          <Button
            variant="outline"
            size="lg"
            className={BUTTON}
            onClick={() => setConfirming(null)}
          >
            {QUEUE.cancel}
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {item.question && fixable && (
            <Button
              size="lg"
              className={`${BUTTON} flex-1 md:flex-none`}
              disabled={pending || !text.trim() || !repoId}
              onClick={fixMerging}
            >
              {confirming === "notes"
                ? QUEUE.confirmMerge(notesLands!.branch)
                : QUEUE.answer}
            </Button>
          )}
          {!appChoice &&
            !item.question &&
            (approvable ? (
              <Button
                size="lg"
                className={`${BUTTON} flex-1 md:flex-none`}
                disabled={pending}
                onClick={() => (merges ? setConfirming("approve") : approve())}
              >
                {approveLabel(approvable, lands)}
              </Button>
            ) : (
              <VerdictPicker
                number={number}
                fixRepos={fixRepos}
                label={QUEUE.decide}
                className={BUTTON}
              />
            ))}
          {!appChoice && toggles("back")}
          {toggles("comment")}
        </div>
      )}

      {open && (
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
          {open === "comment" && fixable && !item.question && repoSelect}
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              variant="outline"
              size="lg"
              className={BUTTON}
              disabled={pending}
            >
              {open === "back" ? QUEUE.sendReview : QUEUE.save}
            </Button>
            {open === "comment" && fixable && !item.question && (
              <Button
                size="lg"
                className={BUTTON}
                disabled={pending || !text.trim()}
                onClick={fixMerging}
              >
                {confirming === "notes"
                  ? QUEUE.confirmMerge(notesLands!.branch)
                  : QUEUE.fixWith}
              </Button>
            )}
          </div>
          {open === "comment" && fixable && !item.question && notesLands && (
            <p className="text-muted-foreground text-xs">
              {QUEUE.fixWithHint}{" "}
              {fixEffect(repoName(item, repoId), notesLands)}
            </p>
          )}
        </form>
      )}

      <div role="status" className="text-success text-sm">
        {note}
      </div>
      <FormError error={error} />

      <details>
        <summary className="text-muted-foreground flex min-h-11 cursor-pointer items-center text-sm font-medium md:min-h-8">
          {QUEUE.more}
        </summary>
        <div className="flex flex-col items-start gap-3 pt-1">
          {!appChoice && (approvable || item.question) && (
            <VerdictPicker
              number={number}
              fixRepos={fixRepos}
              suggested={recommended}
              label={UI.choose}
              held={item.verdict?.deliveryByRules === false}
            />
          )}
          <TriageForm
            key={[item.kind, item.severity].join()}
            number={number}
            kind={item.kind}
            severity={item.severity}
            kindByHand={item.kindByHand}
            severityByHand={item.severityByHand}
          />
          <Link
            href={paths.issue(number)}
            className="text-primary inline-flex min-h-11 items-center font-medium hover:underline md:min-h-8"
          >
            {QUEUE.openIssue}
          </Link>
        </div>
      </details>
    </article>
  )
}
