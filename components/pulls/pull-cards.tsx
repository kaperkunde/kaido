import Link from "next/link"

import { Markdown } from "@/components/fix/markdown"
import { PermissionCard } from "@/components/fix/permission-card"
import { ExternalLink } from "@/components/fix/safe-link"
import { Pill, type Tone } from "@/components/shared/pill"
import { RelativeTime } from "@/components/shared/relative-time"
import { ASK_MAX } from "@/lib/core/contracts/ask"
import { cutShort } from "@/lib/core/fix/cut"
import type { listOpenPulls } from "@/lib/core/pulls/list"
import { isOver } from "@/lib/core/pulls/store"
import { paths } from "@/lib/core/urls"
import { RUNS } from "@/lib/strings/fix"
import { OPINION, PULL_RUN, PULLS, WAITS } from "@/lib/strings/pulls"
import { CARD } from "@/lib/strings/review"

import { BatchActions } from "./batch-actions"
import { BlockCard } from "./block-card"
import { PullActions } from "./pull-actions"
import {
  Judged,
  leadOf,
  LeadLine,
  noOpinion,
  PullStatePill,
} from "./pull-state"
import { Words } from "./words"

export type PullRow = Awaited<ReturnType<typeof listOpenPulls>>["items"][number]

const CHECK_TONES: Record<PullRow["checks"], Tone> = {
  passed: "success",
  failed: "danger",
  running: "primary",
  held: "neutral",
  cancelled: "neutral",
  none: "neutral",
  unknown: "neutral",
}

const LINK =
  "text-primary inline-flex min-h-11 min-w-11 items-center font-medium hover:underline md:min-h-8"

/** Folds away as on an issue's card. Closed, only its target is tall. */
function Fold({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <details className="not-open:-my-2 md:not-open:-my-1">
      <summary className="flex min-h-11 cursor-pointer items-center text-sm underline md:min-h-8">
        {title}
      </summary>
      <div className="flex flex-col gap-2 pb-2 text-sm">{children}</div>
    </details>
  )
}

/** The fixer's latest run on it: background. Its note is plain text. */
function FixerRun({
  run,
  outcome,
}: {
  run: NonNullable<PullRow["fixer"]>
  /** Null where the card says it above. */
  outcome: string | null
}) {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-muted-foreground text-sm">{PULLS.background}</p>
      <div className="flex flex-wrap items-center gap-2">
        {run.merge && run.state === "checking" ? (
          <Pill tone="primary">{PULL_RUN.asked}</Pill>
        ) : (
          // Its outcome says so, with the reason.
          run.state !== "closed" && <PullStatePill state={run.state} />
        )}
        {outcome && <Words text={outcome} />}
      </div>
      {run.note && (
        <Fold title={PULLS.note}>
          <Markdown text={run.note} />
        </Fold>
      )}
      <p className="flex flex-wrap gap-x-4">
        <Link href={paths.pullRun(run.runId)} className={LINK}>
          {PULLS.details}
        </Link>
        {/* The card that asks for a permission has it already. */}
        {!run.permission && (
          <ExternalLink href={run.sessionUrl} className={LINK}>
            {RUNS.session}
          </ExternalLink>
        )}
      </p>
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

/** What it is about and what is asked. An agent's words: plain text only. */
function Question({
  ask,
  summary,
  title,
  stuck,
}: {
  ask: NonNullable<PullRow["ask"]>
  /** The whole of what the form's may be cut from. */
  summary: string
  /** Stands above: not said again. */
  title: string
  /** The reason follows below. */
  stuck: boolean
}) {
  const { then } = ask.recommended
  const why = stuck && ask.why === WAITS.you ? null : ask.why
  return (
    <div className="flex min-w-0 flex-col gap-2 pt-1">
      {summary !== title && <Words text={summary} />}
      <div>
        <p className="font-semibold wrap-anywhere">{ask.question}</p>
        {why && why !== ask.summary && (
          <p className="text-muted-foreground text-sm wrap-anywhere">{why}</p>
        )}
        {then && <p className="text-sm wrap-anywhere">{then}</p>}
      </div>
    </div>
  )
}

/**
 * One card: what is asked or what is next, and why, then the buttons, and only
 * then the background, so that nobody has to work out from the states what to
 * do. What explains a question folds away.
 */
function PullCard({ pull, merge }: { pull: PullRow; merge: boolean }) {
  const { ask, opinion, hold, waitsFor, fixer, fixRun, judged } = pull
  const open = !pull.merged && !pull.closed
  const permission = open ? fixer?.permission : null
  // What a person does about it stands in place of the line that says so.
  const block = merge && open && !permission && !ask ? pull.block : null
  const lead = ask || (block && pull.needsYou) ? null : leadOf(pull)
  /** What stands at the top already. The form's words may be cut. */
  const told = [ask?.summary, ask?.why, lead?.text]
  const isTold = (words: string) =>
    told.includes(words) || told.includes(cutShort(words, ASK_MAX.text))
  const none = opinion && !opinion.verdict ? noOpinion(opinion) : null
  // Why it can be closed is in the run's outcome.
  const judgedAbove = judged !== null && pull.close === null
  const said =
    fixer?.outcome &&
    !(block && fixer.stuck) &&
    !judgedAbove &&
    !(hold && fixer.outcome.endsWith(hold))
      ? fixer.outcome
      : null
  // What stopped the fixer is why it needs a person; why it closed is the news.
  const saidAbove = Boolean(pull.closed || fixer?.state === "blocked")
  const answers = pull.needsYou && fixRun?.working ? fixRun : null
  const working = fixer !== null && !isOver(fixer.state)

  const advice = (
    <>
      {opinion?.summary && !isTold(opinion.summary) && (
        <Words text={opinion.summary} />
      )}
      {/* Once the fixer is at it, somebody has decided already. */}
      {opinion?.verdict && !working && (
        <p className="text-muted-foreground text-sm">
          {OPINION.recommends}: {OPINION.verdict[opinion.verdict]}
        </p>
      )}
      {judged &&
        !isTold(judged.reason) &&
        !(hold && judged.reason.endsWith(hold)) && <Judged {...judged} />}
    </>
  )
  const work = fixer && !pull.merged && (
    <FixerRun run={fixer} outcome={saidAbove ? null : said} />
  )
  const waits = waitsFor && waitsFor !== hold && !isTold(waitsFor)
  const explained = Boolean(
    ask ? opinion?.verdict || judged || waits || work : work,
  )

  return (
    <li className="border-border bg-card rounded-card flex min-w-0 flex-col gap-1 border p-4">
      {pull.url?.startsWith("https://") ? (
        <ExternalLink
          href={pull.url}
          // As tall as a target, without the empty space of one.
          className="-my-3 flex items-center py-3 font-semibold hover:underline md:my-0 md:py-0"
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

      {ask && (
        <Question
          ask={ask}
          summary={
            [opinion?.summary, pull.title].find(
              (words) => words && cutShort(words, ASK_MAX.text) === ask.summary,
            ) ?? ask.summary
          }
          title={pull.title}
          stuck={fixer?.stuck ?? false}
        />
      )}
      {permission ? (
        <PermissionCard
          pull
          runId={fixer!.runId}
          asked={permission}
          sessionUrl={fixer!.sessionUrl}
        />
      ) : (
        lead && <LeadLine {...lead} />
      )}
      {block && (
        <BlockCard
          block={block}
          repoId={pull.repoId}
          runId={working && fixer.merge ? fixer.runId : null}
          seen={pull}
        />
      )}
      {said && !permission && saidAbove && !isTold(said) && (
        <Words text={said} />
      )}
      {hold && !saysHold(pull) && !isTold(hold) && <Words text={hold} />}
      {/* In sight, so that nobody takes the question for Kaido's advice. */}
      {none && !isTold(none) && (
        <p className="text-muted-foreground text-sm">{none}</p>
      )}
      {!ask && advice}
      {pull.protectedChange && <Words text={pull.protectedChange} />}
      {pull.inMain && <Words text={pull.inMain} />}

      {answers && (
        <Link href={paths.fixRun(answers.id)} className={LINK}>
          {PULLS.answerIn(answers.number)}
        </Link>
      )}
      {merge && pull.github && open && !permission && (
        <div className="mt-1">
          {pull.batch ? (
            <BatchActions
              repoId={pull.repoId}
              number={pull.number}
              batch={pull.batch}
            />
          ) : (
            <PullActions pull={pull} />
          )}
        </div>
      )}

      <div className="border-border mt-2 flex flex-col gap-2 border-t pt-2 empty:hidden">
        {/* Nobody has to do anything about its checks any more. */}
        {!pull.closed && (
          <p className="flex flex-wrap gap-1">
            {pull.needsPerson && waitsFor !== WAITS.person && (
              <Pill tone="warning">{PULLS.needsPerson}</Pill>
            )}
            {pull.draft && <Pill>{PULLS.draft}</Pill>}
            <Pill tone={CHECK_TONES[pull.checks]}>
              {PULLS.checks[pull.checks]}
            </Pill>
            {pull.conflicts && <Pill tone="danger">{PULLS.conflicts}</Pill>}
          </p>
        )}
        {ask
          ? explained && (
              <Fold title={CARD.detailsHere}>
                {advice}
                {waits && (
                  <p className="text-sm wrap-anywhere">
                    <bdi>{waitsFor}</bdi>
                  </p>
                )}
                {work}
              </Fold>
            )
          : work}
        {(pull.issueNumber !== null || fixRun) && (
          // Its links are taller than their words, and must not lie over others.
          <p
            className={`-mb-3 flex flex-wrap gap-x-4 md:-mb-1.5 ${explained ? "" : "-mt-3 md:-mt-1.5"}`}
          >
            {pull.issueNumber !== null && (
              <Link href={paths.issue(pull.issueNumber)} className={LINK}>
                {PULLS.issue(pull.issueNumber)}
              </Link>
            )}
            {fixRun && !answers && (
              <Link href={paths.fixRun(fixRun.id)} className={LINK}>
                {PULLS.fixRun(fixRun.number)}
              </Link>
            )}
            {fixRun && (
              <ExternalLink href={fixRun.sessionUrl} className={LINK}>
                {RUNS.session}
              </ExternalLink>
            )}
          </p>
        )}
      </div>
    </li>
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
        <PullCard
          key={`${pull.repoId}#${pull.number}`}
          pull={pull}
          merge={merge}
        />
      ))}
    </ul>
  )
}
