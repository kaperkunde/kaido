import Link from "next/link"
import type { z } from "zod"

import { IssueCard } from "@/components/cards/show"
import { ExternalLink } from "@/components/fix/safe-link"
import { Pill, type Tone } from "@/components/shared/pill"
import { RelativeTime } from "@/components/shared/relative-time"
import type { mainBranches } from "@/lib/core/actions/main"
import { paths } from "@/lib/core/urls"
import { MAIN } from "@/lib/strings/main"
import { PULLS } from "@/lib/strings/pulls"

type RepoRow = z.output<typeof mainBranches.output>["repositories"][number]
type CheckRow = RepoRow["checks"][number]

const TONES: Record<CheckRow["state"], Tone> = {
  failing: "danger",
  passing: "success",
  running: "primary",
}

const LINK =
  "text-primary inline-flex min-h-11 min-w-11 items-center font-medium hover:underline md:min-h-8"

/** Why nothing fixes it yet, where the card of its issue does not say it. */
function Fix({ repo, check }: { repo: RepoRow; check: CheckRow }) {
  if (!check.fix || check.fix === "ready") return null
  if (check.pull) {
    const { number, url, ready, waitsFor } = check.pull
    return (
      <p className="flex flex-wrap items-center gap-x-2 text-sm">
        <ExternalLink href={url} className={LINK}>
          {MAIN.pull(number)}
        </ExternalLink>
        {ready && <Pill tone="success">{PULLS.ready}</Pill>}
        {waitsFor && <bdi className="wrap-anywhere">{waitsFor}</bdi>}
      </p>
    )
  }
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-sm">
      <span>{MAIN.fixState[check.fix]}</span>
      {check.fix === "off" && repo.app && (
        <Link href={paths.app(repo.app, "fix")} className={LINK}>
          {MAIN.fixSetup}
        </Link>
      )}
      {check.fix === "no_app" && (
        <Link href={paths.repositories()} className={LINK}>
          {MAIN.repositories}
        </Link>
      )}
    </p>
  )
}

/** Its words come from the forge: plain text only. */
function Check({
  repo,
  check,
  withCards,
}: {
  repo: RepoRow
  check: CheckRow
  withCards: boolean
}) {
  const since = check.failingSince
  return (
    <li className="border-border flex min-w-0 flex-col gap-1 border-t pt-3">
      <p className="flex flex-wrap items-center gap-2">
        <Pill tone={TONES[check.state]}>{MAIN.state[check.state]}</Pill>
        <bdi className="min-w-0 font-semibold wrap-anywhere">{check.name}</bdi>
        <bdi className="text-muted-foreground text-xs wrap-anywhere">
          {check.branch}
        </bdi>
      </p>
      {since && (
        <p className="text-sm wrap-anywhere">
          {MAIN.since} <RelativeTime date={since.finishedAt} />
          {check.step && (
            <>
              {" · "}
              <bdi>{MAIN.step(check.step)}</bdi>
            </>
          )}
        </p>
      )}
      <p className="text-muted-foreground text-xs wrap-anywhere">
        {since && <>{MAIN.sinceCommit(since)} · </>}
        {MAIN.latest(check.latest)}
        {check.state !== "running" && (
          <>
            {", "}
            <RelativeTime date={check.latest.finishedAt} />
          </>
        )}
        {check.newerRunning && <> · {MAIN.rerunning}</>}
      </p>
      <p className="flex flex-wrap gap-x-4">
        <ExternalLink href={check.latest.url} className={LINK}>
          {MAIN.run}
        </ExternalLink>
        {check.issueNumber !== null && check.state === "failing" && (
          <Link href={paths.issue(check.issueNumber)} className={LINK}>
            {MAIN.issue(check.issueNumber)}
          </Link>
        )}
      </p>
      {check.issueNumber !== null && check.state === "failing" && withCards ? (
        <IssueCard number={check.issueNumber} />
      ) : (
        <Fix repo={repo} check={check} />
      )}
    </li>
  )
}

/**
 * One card a repository, what fails first. `withCards`: each failure has the
 * card of its issue; the overview has those above already.
 */
export function MainBranchCards({
  repos,
  withCards = false,
}: {
  repos: RepoRow[]
  withCards?: boolean
}) {
  return (
    <ul className="flex flex-col gap-2">
      {repos.map((repo) => (
        <li
          key={repo.id}
          className="border-border bg-card rounded-card flex min-w-0 flex-col gap-3 border p-4"
        >
          <h3 className="font-semibold wrap-anywhere">{repo.fullName}</h3>
          {repo.error && (
            <p className="text-warning text-sm wrap-anywhere">
              {MAIN.unreadable} {repo.error}
              {repo.readAt && (
                <>
                  {" "}
                  {MAIN.showingFrom} <RelativeTime date={repo.readAt} />.
                </>
              )}
            </p>
          )}
          {repo.checks.length > 0 ? (
            <ul className="flex flex-col gap-3">
              {repo.checks.map((check) => (
                <Check
                  key={`${check.branch}:${check.name}:${check.workflow}`}
                  repo={repo}
                  check={check}
                  withCards={withCards}
                />
              ))}
            </ul>
          ) : (
            !repo.error && (
              <p className="text-muted-foreground text-sm">
                {repo.readAt ? MAIN.none : MAIN.notReadYet}
              </p>
            )
          )}
        </li>
      ))}
    </ul>
  )
}
