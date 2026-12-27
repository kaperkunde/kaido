import { Disclosure } from "@kaperkunde/ui/disclosure"
import Link from "next/link"

import { ExternalLink } from "@/components/fix/safe-link"
import { Pill, type Tone } from "@/components/shared/pill"
import { RelativeTime } from "@/components/shared/relative-time"
import type { listOpenPulls } from "@/lib/core/pulls/list"
import { isOver } from "@/lib/core/pulls/store"
import { paths } from "@/lib/core/urls"
import { OPINION, PULL_RUN, PULLS, WAITS } from "@/lib/strings/pulls"

import { PullActions } from "./pull-actions"
import {
  Judged,
  leadOf,
  LeadLine,
  noOpinion,
  PullStatePill,
} from "./pull-state"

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
        <Disclosure title={PULLS.note}>
          <p className="text-sm wrap-anywhere whitespace-pre-wrap">
            {run.note}
          </p>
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

/** The card says it already, in its lead or in the reason for that. */
const isSaid = ({ opinion, hold, checks, conflicts }: PullRow, waits: string) =>
  waits === hold ||
  waits === opinion?.summary ||
  (opinion?.verdict === "close" && waits === WAITS.close) ||
  (opinion?.verdict === "fix" &&
    (waits === WAITS.fixFirst || checks === "failed" || conflicts === true))

/**
 * One card: what is next and why, the buttons, and only then the background,
 * so that nobody has to work out from the states what to do.
 */
function PullCard({ pull, merge }: { pull: PullRow; merge: boolean }) {
  const { opinion, hold, waitsFor, fixer, fixRun, judged } = pull
  const lead = leadOf(pull)
  const none = opinion && !opinion.verdict ? noOpinion(opinion) : null
  // Why it can be closed is in the run's outcome.
  const judgedAbove = judged !== null && pull.close === null
  const said =
    fixer?.outcome && !judgedAbove && !(hold && fixer.outcome.endsWith(hold))
      ? fixer.outcome
      : null
  // What stopped the fixer is why it needs a person; why it closed is the news.
  const saidAbove = Boolean(pull.closed || fixer?.state === "blocked")
  const asks = pull.needsYou && fixRun?.working ? fixRun : null
  const working = fixer !== null && !isOver(fixer.state)
  const open = !pull.merged && !pull.closed
  return (
    <li className="border-border bg-card rounded-card flex min-w-0 flex-col gap-1 border p-4">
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

      {lead && <LeadLine {...lead} />}
      {fixer && said && saidAbove && <Words text={said} />}
      {hold && !saysHold(pull) && <Words text={hold} />}
      {opinion?.summary && <Words text={opinion.summary} />}
      {none && none !== lead?.text && (
        <p className="text-muted-foreground text-sm">{none}</p>
      )}
      {lead?.advised && waitsFor && !isSaid(pull, waitsFor) && (
        <p className="text-sm wrap-anywhere">
          <bdi>{waitsFor}</bdi>
        </p>
      )}
      {/* Once the fixer is at it, somebody has decided already. */}
      {opinion?.verdict && !lead?.advised && !working && (
        <p className="text-muted-foreground text-sm">
          {OPINION.recommends}: {OPINION.verdict[opinion.verdict]}
        </p>
      )}
      {judged && !(hold && judged.reason.endsWith(hold)) && (
        <Judged {...judged} />
      )}
      {pull.protectedChange && <Words text={pull.protectedChange} />}

      {asks && (
        <Link href={paths.fixRun(asks.id)} className={LINK}>
          {PULLS.answerIn(asks.number)}
        </Link>
      )}
      {merge && pull.github && open && (
        <div className="mt-1">
          <PullActions pull={pull} />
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
        {fixer && !pull.merged && (
          <FixerRun run={fixer} outcome={saidAbove ? null : said} />
        )}
        {(pull.issueNumber !== null || (fixRun && !asks)) && (
          <p className="flex flex-wrap gap-x-4">
            {pull.issueNumber !== null && (
              <Link href={paths.issue(pull.issueNumber)} className={LINK}>
                {PULLS.issue(pull.issueNumber)}
              </Link>
            )}
            {fixRun && !asks && (
              <Link href={paths.fixRun(fixRun.id)} className={LINK}>
                {PULLS.fixRun(fixRun.number)}
              </Link>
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
