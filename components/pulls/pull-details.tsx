import Link from "next/link"

import { Markdown } from "@/components/fix/markdown"
import { ExternalLink } from "@/components/fix/safe-link"
import { Pill, type Tone } from "@/components/shared/pill"
import { RelativeTime } from "@/components/shared/relative-time"
import type { PullRow } from "@/lib/core/pulls/list"
import { isOver } from "@/lib/core/pulls/store"
import { paths } from "@/lib/core/urls"
import { RUNS } from "@/lib/strings/fix"
import { DRAFT, MERGE, OPINION, PULLS } from "@/lib/strings/pulls"

import { BatchActions } from "./batch-actions"
import { CancelMerge } from "./cancel-merge"
import { Judged, noOpinion } from "./pull-state"
import { Words } from "./words"

const CHECK_TONES: Record<PullRow["checks"], Tone> = {
  passed: "success",
  failed: "danger",
  running: "primary",
  held: "neutral",
  cancelled: "neutral",
  none: "neutral",
  unknown: "neutral",
}

const CARD =
  "border-border bg-card rounded-card flex min-w-0 flex-col gap-2 border p-4"
const LINK =
  "text-primary inline-flex min-h-11 min-w-11 items-center font-medium hover:underline md:min-h-8"

/**
 * What there is to know about a pull request besides its card: its checks,
 * what Kaido thinks of it and why, and the fixer's runs. Words from the forge
 * and from a session: plain text only.
 */
export function PullDetails({ pull }: { pull: PullRow }) {
  const { opinion, fixer, fixRun, judged, hold, block, batch, draftWhy } = pull
  const none = opinion && !opinion.verdict ? noOpinion(opinion) : null
  const waiting = fixer?.merge && !isOver(fixer.state) ? fixer : null
  return (
    <>
      <section className={CARD}>
        <h2>{PULLS.about}</h2>
        <p className="wrap-anywhere">
          <bdi>{pull.title}</bdi>
        </p>
        <p className="text-muted-foreground text-sm wrap-anywhere">
          {pull.repo} #{pull.number} ·{" "}
          {pull.openedBy === "kaido" ? (
            PULLS.byKaido
          ) : (
            <bdi>{PULLS.by(pull.author)}</bdi>
          )}{" "}
          · <RelativeTime date={pull.createdAt} /> ·{" "}
          <bdi>{PULLS.into(pull.base)}</bdi>
        </p>
        <p className="flex flex-wrap gap-1">
          {pull.needsPerson && <Pill tone="warning">{PULLS.needsPerson}</Pill>}
          {pull.draft && <Pill>{PULLS.draft}</Pill>}
          <Pill tone={CHECK_TONES[pull.checks]}>
            {PULLS.checks[pull.checks]}
          </Pill>
          {pull.conflicts && <Pill tone="danger">{PULLS.conflicts}</Pill>}
        </p>
        {pull.waitsFor && <Words text={pull.waitsFor} />}
        {pull.protectedChange && <Words text={pull.protectedChange} />}
        {pull.inMain && <Words text={pull.inMain} />}
        <p className="flex flex-wrap gap-x-4">
          <ExternalLink href={pull.url} className={LINK}>
            {PULLS.onForge(pull.github ? "GitHub" : "Forgejo")}
          </ExternalLink>
          {pull.issueNumber !== null && (
            <Link href={paths.issue(pull.issueNumber)} className={LINK}>
              {PULLS.issue(pull.issueNumber)}
            </Link>
          )}
          {fixRun && (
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
        {batch && (
          <BatchActions
            repoId={pull.repoId}
            number={pull.number}
            batch={batch}
          />
        )}
        {waiting && waiting.state !== "merging" && !batch && (
          <CancelMerge runId={waiting.runId} label={MERGE.cancel} />
        )}
      </section>

      {draftWhy && (
        <section className={CARD}>
          <h2>{DRAFT.title}</h2>
          {draftWhy.needs.length > 0 && (
            <>
              <h3 className="text-sm">{DRAFT.needs}</h3>
              <ul className="flex flex-col gap-1 text-sm">
                {draftWhy.needs.map(({ name, open, pull: other }) => (
                  <li
                    key={name}
                    className="flex flex-wrap items-center gap-x-2 gap-y-1"
                  >
                    {other ? (
                      <Link
                        href={paths.pull(other.repoId, other.number)}
                        className={LINK}
                      >
                        {name}
                      </Link>
                    ) : (
                      <bdi className="wrap-anywhere">{name}</bdi>
                    )}
                    <Pill>
                      {open === null
                        ? DRAFT.unknown
                        : open
                          ? DRAFT.open
                          : DRAFT.closed}
                    </Pill>
                    {other?.draft && <Pill>{PULLS.draft}</Pill>}
                    {other && (
                      <Pill tone={CHECK_TONES[other.checks]}>
                        {PULLS.checks[other.checks]}
                      </Pill>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {draftWhy.next && (
            <>
              <h3 className="text-sm">{DRAFT.after}</h3>
              <Words text={draftWhy.next} />
            </>
          )}
          {draftWhy.description !== null && (
            <>
              <h3 className="text-sm">{DRAFT.description}</h3>
              <Words text={draftWhy.description || DRAFT.empty} />
            </>
          )}
        </section>
      )}

      {(opinion || judged || hold) && (
        <section className={CARD}>
          <h2>{OPINION.title}</h2>
          {opinion?.verdict && (
            <p className="text-sm">
              {OPINION.recommends}: {OPINION.verdict[opinion.verdict]}
            </p>
          )}
          {none && <p className="text-muted-foreground text-sm">{none}</p>}
          {opinion?.summary && <Words text={opinion.summary} />}
          {hold && hold !== opinion?.summary && <Words text={hold} />}
          {judged && <Judged {...judged} />}
        </section>
      )}

      {block && block.steps.length > 0 && (
        <section className={CARD}>
          <h2>{block.title}</h2>
          <p className="text-sm wrap-anywhere">{block.why}</p>
          <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm">
            {block.steps.map((step) => (
              <li key={step.text} className="wrap-anywhere">
                {step.text}{" "}
                <ExternalLink href={step.url ?? null} className={LINK}>
                  {step.url ?? ""}
                </ExternalLink>
              </li>
            ))}
          </ol>
        </section>
      )}

      {fixer && (
        <section className={CARD}>
          <h2>{PULLS.background}</h2>
          {fixer.outcome && <Words text={fixer.outcome} />}
          {fixer.note && <Markdown text={fixer.note} />}
          <p className="flex flex-wrap gap-x-4">
            <Link href={paths.pullRun(fixer.runId)} className={LINK}>
              {PULLS.details}
            </Link>
            <ExternalLink href={fixer.sessionUrl} className={LINK}>
              {RUNS.session}
            </ExternalLink>
          </p>
        </section>
      )}
    </>
  )
}
