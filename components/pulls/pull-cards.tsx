import { Disclosure } from "@kaperkunde/ui/disclosure"
import Link from "next/link"

import { Markdown } from "@/components/fix/markdown"
import { ExternalLink } from "@/components/fix/safe-link"
import { Pill, type Tone } from "@/components/shared/pill"
import { RelativeTime } from "@/components/shared/relative-time"
import type { listOpenPulls } from "@/lib/core/pulls/list"
import { paths } from "@/lib/core/urls"
import { OPINION, PULL_RUN, PULLS } from "@/lib/strings/pulls"
import { CARD } from "@/lib/strings/review"

import { PullActions } from "./pull-actions"
import { Judged, OpinionLine, PullStatePill } from "./pull-state"

export type PullRow = Awaited<ReturnType<typeof listOpenPulls>>["items"][number]

const CHECK_TONES: Record<PullRow["checks"], Tone> = {
  passed: "success",
  failed: "danger",
  running: "primary",
  held: "neutral",
  none: "neutral",
  unknown: "neutral",
}

const LINK =
  "text-primary inline-flex min-h-11 min-w-11 items-center font-medium hover:underline md:min-h-8"

const SHORT = 180

/** Somebody else's words: plain text, a long one with the rest behind "More". */
export function Words({ text }: { text: string }) {
  if (text.length <= SHORT) {
    return <span className="min-w-0 text-sm wrap-anywhere">{text}</span>
  }
  return (
    <div className="min-w-0 text-sm">
      <p className="wrap-anywhere">
        {text.slice(0, SHORT).replace(/\s+\S*$/, "")}…
      </p>
      <Disclosure title={PULLS.more}>
        <p className="wrap-anywhere whitespace-pre-wrap">{text}</p>
      </Disclosure>
    </div>
  )
}

/** The fixer's latest run on it. Its note is plain text. */
function FixerRun({
  run,
  judged,
  hold,
}: {
  run: NonNullable<PullRow["fixer"]>
  /** The card says above what became of it, and why. */
  judged: boolean
  /** Said above: not a second time. */
  hold: string | null
}) {
  return (
    <div className="border-border mt-2 flex flex-col gap-1 border-t pt-2">
      <div className="flex flex-wrap items-center gap-2">
        {/* A merge that waits says above what for. */}
        {run.merge && !judged && run.state === "checking" ? (
          <Pill tone="primary">{PULL_RUN.asked}</Pill>
        ) : (
          // Its outcome says so, with the reason.
          (judged || run.state !== "closed") && (
            <PullStatePill state={run.state} />
          )
        )}
        {run.outcome && !judged && !(hold && run.outcome.endsWith(hold)) && (
          <Words text={run.outcome} />
        )}
      </div>
      {run.note && (
        <Disclosure title={PULLS.note}>
          <Markdown text={run.note} />
        </Disclosure>
      )}
      <Link href={paths.pullRun(run.runId)} className={LINK}>
        {PULLS.details}
      </Link>
    </div>
  )
}

/** The opinion's line has the reason to hold it already. */
const saysHold = ({ opinion, hold }: PullRow) =>
  Boolean(
    hold &&
    opinion?.summary &&
    (opinion.summary === hold ||
      // The words of a hold to close are the opinion's.
      (opinion.verdict === "close" && hold.endsWith(opinion.summary))),
  )

/** The card says it above: not a second time. */
const isSaid = ({ opinion, hold }: PullRow, waitsFor: string) =>
  waitsFor === hold ||
  waitsFor === opinion?.summary ||
  (opinion?.state === "looking" && waitsFor === OPINION.looking)

/** What it is about and what is asked. An agent's words: plain text only. */
function Question({ ask }: { ask: NonNullable<PullRow["ask"]> }) {
  const { then } = ask.recommended
  return (
    <div className="flex min-w-0 flex-col gap-2 pt-1">
      <Words text={ask.summary} />
      <div>
        <p className="font-semibold wrap-anywhere">{ask.question}</p>
        {ask.why && ask.why !== ask.summary && (
          <p className="text-muted-foreground text-sm wrap-anywhere">
            {ask.why}
          </p>
        )}
        {then && <p className="text-sm wrap-anywhere">{then}</p>}
      </div>
    </div>
  )
}

const hasBackground = (pull: PullRow) =>
  Boolean(
    pull.opinion ||
    pull.hold ||
    pull.waitsFor ||
    pull.judged ||
    (pull.fixer && !pull.merged),
  )

/** What explains where it stands. */
function Background({ pull }: { pull: PullRow }) {
  return (
    <>
      {pull.hold && !saysHold(pull) && <Words text={pull.hold} />}
      {pull.waitsFor && !isSaid(pull, pull.waitsFor) && (
        <p className="text-sm wrap-anywhere">
          <bdi>{pull.waitsFor}</bdi>
        </p>
      )}
      {pull.judged &&
        !(pull.hold && pull.judged.reason.endsWith(pull.hold)) && (
          <Judged {...pull.judged} />
        )}
      {pull.fixer && !pull.merged && (
        <FixerRun
          run={pull.fixer}
          // Why it can be closed is in the run's outcome.
          judged={pull.judged !== null && pull.close === null}
          hold={pull.hold}
        />
      )}
    </>
  )
}

/** One card a pull request. Its words come from the forge: plain text only. */
export function PullCards({
  pulls,
  merge = false,
}: {
  pulls: PullRow[]
  /** Each card with its Merge button. */
  merge?: boolean
}) {
  return (
    <ul className="flex flex-col gap-2">
      {pulls.map((pull) => (
        <li
          key={`${pull.repoId}#${pull.number}`}
          className="border-border bg-card rounded-card flex min-w-0 flex-col gap-1 border p-4"
        >
          {pull.url?.startsWith("https://") ? (
            <ExternalLink
              href={pull.url}
              className="flex min-h-11 items-center font-semibold hover:underline md:min-h-0"
            >
              <bdi className="min-w-0 wrap-anywhere">{pull.title}</bdi>
            </ExternalLink>
          ) : (
            <bdi className="font-semibold wrap-anywhere">{pull.title}</bdi>
          )}
          <p className="text-muted-foreground text-xs wrap-anywhere">
            {pull.repo} #{pull.number} ·{" "}
            {pull.openedBy === "kaido" ? (
              PULLS.byKaido
            ) : (
              <bdi>{PULLS.by(pull.author)}</bdi>
            )}{" "}
            · <RelativeTime date={pull.createdAt} /> ·{" "}
            <bdi>{PULLS.into(pull.base)}</bdi>
          </p>
          {pull.ask ? (
            <Question ask={pull.ask} />
          ) : (
            pull.opinion && <OpinionLine {...pull.opinion} />
          )}
          {/* Nobody has to do anything about its checks any more. */}
          {!pull.closed && (
            <p className="mt-1 flex flex-wrap gap-1">
              {pull.ready && <Pill tone="success">{PULLS.ready}</Pill>}
              {pull.merged && (
                <Pill tone="success">{PULL_RUN.state.merged}</Pill>
              )}
              {pull.needsPerson && (
                <Pill tone="warning">{PULLS.needsPerson}</Pill>
              )}
              {pull.draft && <Pill>{PULLS.draft}</Pill>}
              <Pill tone={CHECK_TONES[pull.checks]}>
                {PULLS.checks[pull.checks]}
              </Pill>
              {pull.conflicts && <Pill tone="danger">{PULLS.conflicts}</Pill>}
            </p>
          )}
          {pull.protectedChange && <Words text={pull.protectedChange} />}
          {!pull.ask && <Background pull={pull} />}
          {merge && pull.github && !pull.merged && !pull.closed && (
            <PullActions pull={pull} />
          )}
          {pull.ask && hasBackground(pull) && (
            <Disclosure title={CARD.detailsHere}>
              {pull.opinion && <OpinionLine {...pull.opinion} />}
              <Background pull={pull} />
            </Disclosure>
          )}
          {(pull.issueNumber !== null || pull.fixRun) && (
            <p className="flex flex-wrap gap-x-4">
              {pull.issueNumber !== null && (
                <Link href={paths.issue(pull.issueNumber)} className={LINK}>
                  {PULLS.issue(pull.issueNumber)}
                </Link>
              )}
              {pull.fixRun && (
                <Link href={paths.fixRun(pull.fixRun.id)} className={LINK}>
                  {PULLS.fixRun(pull.fixRun.number)}
                </Link>
              )}
            </p>
          )}
        </li>
      ))}
    </ul>
  )
}
