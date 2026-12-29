"use client"

import { Button } from "@kaperkunde/ui/button"
import { FormError } from "@kaperkunde/ui/form-status"
import { Select, Textarea } from "@kaperkunde/ui/input"
import Link from "next/link"
import { useId, useRef, useState, useTransition } from "react"
import type { z } from "zod"

import { CancelFix } from "@/components/fix/close-or-cancel"
import { withWords } from "@/components/fix/fixer-ask"
import { Markdown } from "@/components/fix/markdown"
import { Words } from "@/components/pulls/words"
import { Pill } from "@/components/shared/pill"
import {
  approveReviewAction,
  commentToFixerAction,
  getIssueAction,
  reviewIssueAction,
  setVerdictAction,
} from "@/lib/actions/review"
import type { listReviewQueue } from "@/lib/core/actions/review"
import type { AskOption } from "@/lib/core/contracts/ask"
import type { CloseReasonInput, Decision } from "@/lib/core/contracts/verdict"
import { oneLine } from "@/lib/core/fix/cut"
import {
  landing as landingOf,
  type DeliveryRepo,
} from "@/lib/core/fix/delivery"
import { paths } from "@/lib/core/urls"
import { ABANDON, COMMENTS, RESUME } from "@/lib/strings/fix"
import { READS } from "@/lib/strings/reads"
import { CARD, QUEUE } from "@/lib/strings/review"

import { AppChoice } from "./app-choice"
import { FixNotes } from "./fix-notes"
import { FixingOff } from "./fixing-off"
import { Rating } from "./rating"
import { GiveButton, ReadsField, useReads } from "./reads-field"
import { TARGET } from "./target"
import { VerdictPicker } from "./verdict-picker"

export type QueueItem = z.output<typeof listReviewQueue.output>["items"][number]

/** What the card shows of it, in the list and on the issue's page. */
export type CardItem = Omit<QueueItem, "verdict" | "suggestion"> & {
  reasoning: string | null
  /** Whether a suggested delivery came from the rules. */
  byRules: boolean
}

/** How each repository's fixes land when a verdict does not say. */
export type RepoLanding = Record<string, DeliveryRepo>

type Lands = { kind: DeliveryRepo["strategy"]; branch: string }

/** The same choice the server makes, for the words on the card. */
function landing(item: CardItem, repoId: string, repos: RepoLanding): Lands {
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

const repoName = (item: CardItem, repoId: string) =>
  item.fixRepos.find((row) => row.id === repoId)?.fullName.split("/")[1] ?? ""

function fixEffect(lands: Lands): string {
  const words = QUEUE.effect
  if (lands.kind === "merge_dev") return words.merge(lands.branch)
  return lands.kind === "pr" ? words.pr : words.branch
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

const CLOSES: Partial<Record<AskOption["action"], CloseReasonInput>> = {
  close_fixed: "fixed",
  close_wont_fix: "wont_fix",
  close_not_a_bug: "not_a_bug",
  close_spam: "spam",
}

/** A button. */
type Choice = {
  label: string
  /** What it does, in one line, where the label does not say it all. */
  effect?: string
  disabled?: boolean
  /** It opens a form first. */
  opens?: boolean
}

type Detail = Extract<
  Awaited<ReturnType<typeof getIssueAction>>,
  { status: "ok" }
>

const BUTTON =
  "h-auto min-h-11 max-w-full px-3 py-2 text-left text-sm break-words whitespace-normal"

/** Where the card has the start of the reasoning only, all of it. */
const wholeWhy = (why: string, reasoning: string | null) =>
  reasoning && why === oneLine(reasoning, why.length) ? reasoning : why

/**
 * One issue that waits for a person: what it is about, what is asked, and a
 * button for each answer, the recommended one first. What fits any issue is
 * behind "More". It is the same in the list and on the issue's page. All that
 * explains it is folded below.
 */
export function DecisionCard({
  item,
  repos,
  finish,
  onPage = false,
}: {
  item: CardItem
  repos: RepoLanding
  /** It was dealt with, in a word. */
  finish?: (text: string, closed?: boolean) => void
  /** On a page that shows the reports and the rating itself. */
  onPage?: boolean
}) {
  const id = useId()
  const { number, recommended, fixRepos, appChoice, ask } = item
  const [open, setOpen] = useState<"words" | "fix" | null>(null)
  const [more, setMore] = useState(false)
  const [text, setText] = useState("")
  const [detail, setDetail] = useState<Detail | null>(null)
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

  /** The answer goes to the session that asked. */
  const resumes = askedHere && item.askedBy?.resumes === true
  const fixable = !appChoice && fixRepos.length > 0
  /** Nothing can be fixed now: the answer is kept until it can. */
  const answersLater =
    item.question && !fixable && item.askedBy?.resumes === true
  // Fixing was switched off since: approving would only be refused.
  const unavailable =
    recommended?.kind === "fix" &&
    !fixRepos.some((row) => row.id === recommended.repoId)
  // A question is answered, not approved.
  const fixSuggested =
    recommended?.kind === "fix" && !unavailable && !item.question
      ? recommended
      : null
  // Where a fix would go: the suggested repository, or the one chosen.
  const target = fixSuggested?.repoId ?? repoId
  const lands = target ? landing(item, target, repos) : null

  const done = (decision: Decision) => {
    setNote(doneWord(decision))
    finish?.(
      doneWord(decision),
      decision.kind === "close" || decision.kind === "duplicate",
    )
  }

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

  /** What was typed is never lost, whichever button is pressed. */
  async function keepWords(): Promise<boolean> {
    if (!text.trim()) return true
    const saved = await commentToFixerAction({ number, text, saveOnly: true })
    if (saved.status === "error") {
      setError(saved.error)
      return false
    }
    setText("")
    return true
  }

  /** The suggestion, when it is not a fix. */
  const approve = (decision: Decision) =>
    act(async () => {
      if (!(await keepWords())) return
      const state = await approveReviewAction({
        number,
        recommendation: item.recommendation ?? undefined,
      })
      if (state.status === "error") return setError(state.error)
      // The list reloads with it: show that, and decide nothing.
      if ("changed" in state && state.changed) return setError(QUEUE.changed)
      done(decision)
    })

  /** Another decision than the suggested one. */
  const decide = (decision: Decision) =>
    act(async () => {
      if (!(await keepWords())) return
      const state = await setVerdictAction({ number, decision })
      if (state.status === "error") return setError(state.error)
      done(decision)
    })

  /**
   * A fix of the chosen repository, with what was typed. The suggested one is
   * an approval; any other is the person's own verdict.
   */
  const fix = (words = text.trim(), names = reads.names) =>
    act(async () => {
      const choosable = fixRepos.find((row) => row.id === target)?.delivery
      const how = lands!.kind
      const notes = words || undefined
      const state = fixSuggested
        ? await approveReviewAction({
            number,
            delivery: choosable && how !== "branch_only" ? how : undefined,
            reads: names,
            notes,
            recommendation: item.recommendation ?? undefined,
          })
        : await setVerdictAction({
            number,
            decision: {
              kind: "fix",
              repoId: target,
              ...(how !== "branch_only" && { delivery: how }),
              ...(item.question && { reads: reads.withReasons(names) }),
            },
            notes,
          })
      if (state.status === "error") return setError(state.error)
      if ("changed" in state && state.changed) {
        setConfirming(false)
        return setError(QUEUE.changed)
      }
      setNote(resumes ? QUEUE.done.answer : QUEUE.done.fix)
      setText("")
      setOpen(null)
      setConfirming(false)
      finish?.(resumes ? QUEUE.done.answer : QUEUE.done.fix)
    })

  /**
   * A comment that triage and the fixer read. It answers nothing,
   * unless there is no other way to answer now.
   */
  const save = () =>
    act(async () => {
      const state = await commentToFixerAction({
        number,
        text,
        saveOnly: item.question && !answersLater,
      })
      if (state.status === "error") return setError(state.error)
      setText("")
      setOpen(null)
      setNote(QUEUE.saved)
    })

  const sendBack = () =>
    act(async () => {
      if (!(await keepWords())) return
      const state = await reviewIssueAction({ number })
      if (state.status === "error") return setError(state.error)
      setNote(QUEUE.reviewed)
      finish?.(QUEUE.reviewed)
    })

  function loadReports(shown: boolean) {
    if (!shown || detail || onPage) return
    start(async () => {
      const state = await getIssueAction({ number })
      if (state.status === "ok") setDetail(state)
      else if (state.status === "error") setError(state.error)
    })
  }

  /** A merge is pressed twice, but not again for a run that goes on. */
  const asksTwice = lands?.kind === "merge_dev" && !resumes
  const fixWith = (words: string, names = reads.names) => {
    if (!asksTwice) return fix(words, names)
    reads.set(names)
    setText(words)
    setConfirming(true)
  }

  // Several repositories: say which first.
  const opens = !fixSuggested && (fixRepos.length > 1 || unavailable)

  /** What "Fix" does not say itself: a pull request is what anyone expects. */
  const fixNews = (to: Lands) =>
    [
      fixRepos.length > 1 && QUEUE.effect.where(repoName(item, target)),
      to.kind !== "pr" && fixEffect(to),
    ]
      .filter(Boolean)
      .join(" ") || undefined

  /** What a button of the card says. Null: there is no such button here. */
  function choiceOf({ action, answer, then }: AskOption): Choice | null {
    const reason = CLOSES[action]
    if (reason) {
      return {
        label: QUEUE.approve.close[reason],
        effect: then ?? (reason === "spam" ? QUEUE.effect.spam : undefined),
      }
    }
    switch (action) {
      case "comment":
        return {
          label: answer!,
          effect: then,
          disabled: !fixable || !target,
        }
      case "fix":
        if (!fixable && !unavailable) return null
        return {
          label:
            lands?.kind === "merge_dev" && !opens
              ? QUEUE.approve.merge
              : QUEUE.approve.fix,
          effect: opens || !lands ? undefined : fixNews(lands),
          disabled: !fixable,
          opens,
        }
      case "hold":
        return {
          label:
            recommended?.kind === "hold" && recommended.waitsFor
              ? QUEUE.approve.holdFor(recommended.waitsFor)
              : QUEUE.approve.hold,
          effect: then,
        }
      case "ask_reporter":
        return recommended?.kind === "ask"
          ? {
              label: QUEUE.approve.ask,
              effect: `${QUEUE.effect.ask} “${recommended.question}”`,
            }
          : null
      case "duplicate":
        return recommended?.kind === "duplicate"
          ? { label: QUEUE.approve.duplicate(recommended.duplicateOf) }
          : null
      default:
        return null
    }
  }

  function press({ action, answer }: AskOption) {
    const reason = CLOSES[action]
    if (reason) {
      return recommended?.kind === "close" && recommended.reason === reason
        ? approve(recommended)
        : decide({ kind: "close", reason })
    }
    if (action === "comment") return fixWith(withWords(answer!, text))
    if (action === "fix") {
      return opens
        ? setOpen(open === "fix" ? null : "fix")
        : fixWith(text.trim())
    }
    if (action === "hold" && recommended?.kind !== "hold") {
      return decide({ kind: "hold" })
    }
    return approve(recommended!)
  }
  const choices = (ask ? [ask.recommended, ...ask.options] : []).flatMap(
    (option, index) => {
      const one = choiceOf(option)
      // Holding fits any issue, unless it is what this one comes down to.
      const general = index > 0 && option.action === "hold" && !option.then
      return one ? [{ option, one, main: index === 0, general }] : []
    },
  )
  const button = ({ option, one, main }: (typeof choices)[number]) => (
    <Button
      key={`${option.action} ${option.answer}`}
      variant={main ? undefined : "outline"}
      size="lg"
      className={BUTTON}
      disabled={pending || one.disabled}
      aria-expanded={one.opens ? open === "fix" : undefined}
      onClick={() => press(option)}
    >
      {one.label}
    </Button>
  )
  const explained = choices.filter(({ one }) => one.effect)

  /** One tap: what the fixer asks for, and the answer that it is there. */
  const asked = item.question ? item.asks.map((read) => read.repo) : []
  const fixed = fixRepos.find((row) => row.id === target)
  const readsField = (fixSuggested || (item.question && fixable)) && (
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
  const repoSelect = (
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
  const reasoning = appChoice?.reason ?? item.reasoning
  const why = ask?.why ? wholeWhy(ask.why, reasoning) : null
  // It stands above, whole or to be opened there.
  const below = reasoning && reasoning !== why ? reasoning : null
  const words = item.question ? CARD.other : QUEUE.comment
  const stage = CARD.stage[item.fixerNoteStep ? "fixing" : "triage"]

  return (
    <article
      aria-busy={pending}
      // The page has its title already.
      {...(onPage
        ? { "aria-label": QUEUE.title }
        : { "aria-labelledby": `${id}-title` })}
      className={`bg-card rounded-card flex min-w-0 flex-col gap-3 border p-4 ${onPage ? "border-warning" : "border-border"}`}
    >
      {/* Triage asks what should happen; the fixer asks while it works. */}
      {onPage && <Pill className="self-start">{stage}</Pill>}
      {!onPage && (
        <div className="-mb-2">
          <h3 id={`${id}-title`} className="font-semibold break-words">
            <Link
              href={paths.issue(number)}
              // As tall as a target: most of it is the card's own edge.
              className="-mt-4 block pt-4 pb-2 hover:underline md:mt-0 md:py-0"
            >
              #{number} {item.title}
            </Link>
          </h3>
          <div className="text-muted-foreground -mt-3 flex flex-wrap items-center gap-x-2 text-xs md:mt-0">
            <Pill>{stage}</Pill>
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
      )}

      {/* An agent's words, like all of the card's: plain text only. */}
      {ask && (
        <>
          <p className="text-sm break-words">{ask.summary}</p>
          <div>
            <p className="font-semibold break-words">{ask.question}</p>
            {why && (
              <div className="text-muted-foreground">
                <Words text={why} lines={3} />
              </div>
            )}
          </div>
        </>
      )}
      {!ask && !appChoice && (
        <p className="text-muted-foreground text-sm">{CARD.preparing}</p>
      )}

      {item.askedBy?.answeredFor && (
        <p className="text-sm font-medium break-words">
          {ABANDON.question.answered}. {RESUME.held(item.askedBy.answeredFor)}
        </p>
      )}
      {!appChoice && fixRepos.length === 0 && (
        <FixingOff app={item.app} name={item.appName} />
      )}
      {unavailable && fixable && (
        <p className="text-sm font-medium">{QUEUE.unavailable}</p>
      )}
      {appChoice && (
        <>
          <p className="text-sm break-words">{reasoning}</p>
          <AppChoice
            number={number}
            suggested={appChoice.suggested}
            apps={appChoice.apps}
          />
        </>
      )}
      {item.question && fixable && !askedHere && (
        <div className="flex flex-col gap-2">
          <p className="text-sm">{QUEUE.askedGone}</p>
          {repoSelect}
        </div>
      )}
      {(fixSuggested || item.reads.length > 0) && readsField}
      {fixable && asked.length > 0 && !confirming && (
        <GiveButton
          asks={item.asks}
          fixed={fixed}
          disabled={pending || !target}
          onClick={() =>
            fixWith(text.trim() || READS.given(asked), [
              ...new Set([...reads.names, ...asked]),
            ])
          }
        />
      )}

      {confirming ? (
        <div className="flex flex-wrap gap-2">
          <Button
            size="lg"
            className={BUTTON}
            disabled={pending}
            onClick={() => fix()}
          >
            {QUEUE.confirmMerge(lands!.branch)}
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
        !appChoice && (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap gap-2">
              {choices.filter(({ general }) => !general).map(button)}
              <Button
                variant="outline"
                size="lg"
                className={BUTTON}
                aria-expanded={more}
                aria-controls={`${id}-more`}
                onClick={() => {
                  setMore(!more)
                  if (open === "words") setOpen(null)
                }}
              >
                {QUEUE.more}
              </Button>
            </div>
            <div
              id={`${id}-more`}
              hidden={!more}
              className="flex flex-wrap gap-2"
            >
              {choices.filter(({ general }) => general).map(button)}
              <Button
                variant="outline"
                size="lg"
                className={BUTTON}
                aria-expanded={open === "words"}
                aria-controls={`${id}-words`}
                onClick={() => setOpen(open === "words" ? null : "words")}
              >
                {words}
              </Button>
              <VerdictPicker
                number={number}
                fixRepos={fixRepos}
                readRepos={item.readRepos}
                reads={item.reads}
                suggested={recommended}
                label={QUEUE.otherDecision}
                className={BUTTON}
                held={!item.byRules}
                notes={text}
                onNotes={setText}
                onApplied={done}
              />
            </div>
            {explained.length > 0 && (
              <ul className="text-muted-foreground flex flex-col gap-0.5 text-sm">
                {explained.map(({ option, one, main }) => (
                  <li
                    key={`${option.action} ${option.answer}`}
                    className="break-words"
                  >
                    <span className="text-foreground font-medium">
                      {one.label}
                    </span>
                    {main && ` (${ABANDON.recommended})`}: {one.effect}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )
      )}

      {open === "fix" && fixable && !confirming && (
        <div className="flex flex-col gap-2">
          {repoSelect}
          <FixNotes value={text} onChange={setText} />
          {lands && <p className="text-sm font-medium">{fixEffect(lands)}</p>}
          <Button
            size="lg"
            className={`${BUTTON} self-start`}
            disabled={pending || !target}
            // This press is the confirmation a merge asks for.
            onClick={() => fix()}
          >
            {asksTwice ? QUEUE.confirmMerge(lands.branch) : QUEUE.approve.fix}
          </Button>
        </div>
      )}

      {open === "words" && !confirming && (
        <form
          id={`${id}-words`}
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (item.question && fixable) fixWith(text.trim())
            else save()
          }}
        >
          <Textarea
            autoFocus
            rows={3}
            maxLength={4000}
            required
            className="h-auto"
            aria-label={words}
            placeholder={words}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setOpen(null)
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.currentTarget.form?.requestSubmit()
              }
            }}
          />
          <p className="text-muted-foreground text-xs">
            {answersLater ? COMMENTS.answersLater : QUEUE.commentHint}
          </p>
          <div className="flex flex-wrap gap-2">
            {item.question && fixable && (
              <Button
                type="submit"
                size="lg"
                className={BUTTON}
                disabled={pending || !text.trim() || !target}
              >
                {CARD.send}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="lg"
              className={BUTTON}
              disabled={pending || !text.trim()}
              onClick={save}
            >
              {answersLater
                ? CARD.send
                : item.question
                  ? QUEUE.saveOnly
                  : QUEUE.save}
            </Button>
          </div>
        </form>
      )}

      {!appChoice && (
        <details
          className="-mt-2 not-open:-mb-3 md:-mt-1 md:not-open:-mb-2"
          onToggle={(event) => loadReports(event.currentTarget.open)}
        >
          <summary className="flex min-h-11 cursor-pointer items-center text-sm underline md:min-h-8">
            {below
              ? onPage
                ? CARD.detailsHere
                : CARD.details
              : onPage
                ? CARD.notesHere
                : CARD.notes}
          </summary>
          <div className="flex flex-col gap-3 pt-1 text-sm">
            {below && (
              <div>
                <p className="text-muted-foreground">{CARD.reasoning}</p>
                <Markdown text={below} />
              </div>
            )}
            {ask?.done && (
              <div>
                <p className="text-muted-foreground">{ABANDON.done}</p>
                <p className="break-words">{ask.done}</p>
              </div>
            )}
            {item.fixerNote && (
              <div>
                <p className="text-muted-foreground">{ABANDON.said}</p>
                <Markdown text={item.fixerNote} />
              </div>
            )}
            {item.question && askedHere && (
              <p className="text-muted-foreground">
                {QUEUE.askedIn(
                  fixRepos.find((row) => row.id === item.askedBy!.repoId)!
                    .fullName,
                )}
              </p>
            )}
            {!onPage && !detail && (
              <p className="text-muted-foreground">{QUEUE.loading}</p>
            )}
            {detail?.reports.map((report) => (
              <div key={report.id} className="bg-muted rounded-lg p-3">
                <p className="text-muted-foreground text-xs">
                  {QUEUE.report(report.reporter)}
                </p>
                <Markdown text={report.text} />
              </div>
            ))}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="lg"
                className={BUTTON}
                disabled={pending}
                onClick={sendBack}
              >
                {QUEUE.sendReview}
              </Button>
              {item.question && item.askedBy && (
                <CancelFix
                  runId={item.askedBy.runId}
                  onDone={() => {
                    setNote(ABANDON.cancelled)
                    finish?.(ABANDON.cancelled)
                  }}
                />
              )}
            </div>
          </div>
        </details>
      )}
      {/* Always there, so that it is read out, and without a gap while empty. */}
      <div role="status" className="text-success text-sm empty:-mt-3">
        {note}
      </div>
      <FormError error={error} />
    </article>
  )
}
