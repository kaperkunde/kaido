import type { z } from "zod"

import { WorkCard } from "@/components/cards/work-card"
import { ExternalLink } from "@/components/fix/safe-link"
import { Pill, type Tone } from "@/components/shared/pill"
import { RelativeTime } from "@/components/shared/relative-time"
import type { mainBranches } from "@/lib/core/actions/main"
import { withMainCards } from "@/lib/core/cards/main"
import type { CardView } from "@/lib/core/cards/types"
import { getDb } from "@/lib/db"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { MAIN } from "@/lib/strings/main"

type RepoRow = z.output<typeof mainBranches.output>["repositories"][number]
type CheckRow = RepoRow["checks"][number]

const TONES: Record<CheckRow["state"], Tone> = {
  failing: "danger",
  passing: "success",
  running: "primary",
}

const LINK =
  "text-primary inline-flex min-h-11 min-w-11 items-center font-medium hover:underline md:min-h-8"

/** The repositories with the card of each failure, for the person signed in. */
export async function readMainCards(repos: RepoRow[]) {
  const org = await currentOrg(await requireAdmin())
  return org ? withMainCards(getDb(), org.id, repos) : []
}

/** Why what is shown of a repository may be old. */
export function MainUnreadable({
  repo: { error, readAt },
}: {
  repo: Pick<RepoRow, "error" | "readAt">
}) {
  return (
    error && (
      <p className="text-warning text-sm wrap-anywhere">
        {MAIN.unreadable} {error}
        {readAt && (
          <>
            {" "}
            {MAIN.showingFrom} <RelativeTime date={readAt} />.
          </>
        )}
      </p>
    )
  )
}

/** Its words come from the forge: plain text only. */
function Check({ check }: { check: CheckRow & { card: CardView | null } }) {
  const since = check.failingSince
  const fixed = check.fix === "next_run"
  return (
    <li className="border-border flex min-w-0 flex-col gap-1 border-t pt-3">
      <p className="flex flex-wrap items-center gap-2">
        <Pill tone={fixed ? "neutral" : TONES[check.state]}>
          {fixed ? MAIN.notRunSince : MAIN.state[check.state]}
        </Pill>
        <bdi className="min-w-0 font-semibold wrap-anywhere">{check.name}</bdi>
        <bdi className="text-muted-foreground text-xs wrap-anywhere">
          {check.branch}
        </bdi>
      </p>
      {since && !fixed && (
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
      {check.card?.actions.some(({ kind }) => kind === "run") ? null : (
        <ExternalLink href={check.latest.url} className={LINK}>
          {MAIN.run}
        </ExternalLink>
      )}
      {check.card && <WorkCard card={check.card} />}
    </li>
  )
}

/** One card a repository, what fails first, each failure with its own card. */
export async function MainBranchCards({ repos }: { repos: RepoRow[] }) {
  return (
    <ul className="flex flex-col gap-2">
      {(await readMainCards(repos)).map((repo) => (
        <li
          key={repo.id}
          className="border-border bg-card rounded-card flex min-w-0 flex-col gap-3 border p-4"
        >
          <h3 className="font-semibold wrap-anywhere">{repo.fullName}</h3>
          <MainUnreadable repo={repo} />
          {repo.checks.length > 0 ? (
            <ul className="flex flex-col gap-3">
              {repo.checks.map((check) => (
                <Check
                  key={`${check.branch}:${check.name}:${check.workflow}`}
                  check={check}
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
