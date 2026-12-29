import { Button, ButtonLink } from "@kaperkunde/ui/button"
import { Disclosure } from "@kaperkunde/ui/disclosure"
import { Select } from "@kaperkunde/ui/input"

import {
  COMPLETED,
  CompletedToggle,
  hidesCompleted,
} from "@/components/fix/completed-toggle"
import { WorkCards } from "@/components/cards/work-card"
import { NoOrganization } from "@/components/issues/parts"
import { KeepFresh } from "@/components/pulls/keep-fresh"
import {
  NEEDS,
  NeedsYouToggle,
  onlyNeedsYou,
} from "@/components/pulls/needs-you-toggle"
import { PullNotices } from "@/components/pulls/pull-notices"
import { PullRunList } from "@/components/pulls/pull-run-list"
import { RunFixerButton } from "@/components/pulls/run-fixer-button"
import { TARGET } from "@/components/review/target"
import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"
import {
  getPullRule,
  listPullRequests,
  listPullRuns,
} from "@/lib/core/actions/pulls"
import { listPullCards } from "@/lib/core/cards/read"
import { isOver } from "@/lib/core/pulls/store"
import { pullRunViews } from "@/lib/core/state/runs"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { runQuery } from "@/lib/server/action"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { MERGE, PULLS } from "@/lib/strings/pulls"

type Params = Record<string, string | string[] | undefined>

const SELECT = "min-h-11 min-w-0 md:min-h-9 md:w-auto"
const PER_PAGE = 50

export default async function PullRequestsPage({
  searchParams,
}: {
  searchParams: Promise<Params>
}) {
  const params = await searchParams
  const { shape } = listPullRequests.input
  const repoId = shape.repoId.safeParse(params.repo || undefined).data
  const openedBy = shape.openedBy.safeParse(params.by || undefined).data
  const needsYou = onlyNeedsYou(params)
  const hideMerged = hidesCompleted(params)
  const page = Math.min(Math.max(Math.trunc(Number(params.page)) || 1, 1), 200)
  const org = await currentOrg(await requireAdmin())
  const result =
    org &&
    (await listPullCards(getDb(), org.id, {
      repoId,
      openedBy,
      needsYou,
      // What an issue's card asks is counted there.
      apart: true,
      hideMerged,
      offset: (page - 1) * PER_PAGE,
      limit: PER_PAGE,
    }))
  if (!result) {
    return (
      <>
        <PageHeader title={PULLS.title} />
        <NoOrganization />
      </>
    )
  }
  const { cards, total, unreadable, notReadYet } = result
  const from = (page - 1) * PER_PAGE
  // A merged one leaves the list: what became of each press stays in sight,
  // unless what is completed is hidden.
  const runs = await runQuery(listPullRuns, { limit: 50 })
  const rule = await runQuery(getPullRule, {})
  const merges =
    runs.ok && !hideMerged
      ? runs.runs
          .filter(
            (run) =>
              (run.mergeAsked && isOver(run.state)) ||
              run.state === "merged" ||
              run.state === "closed",
          )
          .slice(0, 5)
      : []
  const views = await pullRunViews(
    getDb(),
    org.id,
    merges.map(({ id }) => id),
  )

  const chosen = {
    ...(repoId ? { repo: repoId } : {}),
    ...(openedBy ? { by: openedBy } : {}),
  }
  const completed: Record<string, string> = hideMerged
    ? { [COMPLETED.name]: COMPLETED.hidden }
    : {}
  const filters = {
    ...chosen,
    ...(needsYou ? { [NEEDS.name]: NEEDS.you } : {}),
  }
  const href = (to: number) => {
    const query = new URLSearchParams({
      ...filters,
      ...completed,
      page: String(to),
    })
    return `${paths.pullRequests()}?${query}`
  }
  // "No open pull requests" is only said when every repository was read.
  const empty = !result.repositories.length
    ? PULLS.noRepos
    : repoId || openedBy || needsYou
      ? PULLS.noneMatch
      : unreadable.length || notReadYet.length
        ? null
        : PULLS.none

  return (
    <>
      <PageHeader
        title={PULLS.title}
        description={[
          needsYou ? PULLS.needYouCount(total) : PULLS.openCount(total),
          result.ready > 0 && PULLS.readyCount(result.ready),
        ]
          .filter(Boolean)
          .join(" · ")}
        actions={
          <>
            <NeedsYouToggle
              only={needsYou}
              count={result.needYou}
              query={{ ...chosen, ...completed }}
            />
            <CompletedToggle
              path={paths.pullRequests()}
              hidden={hideMerged}
              query={filters}
            />
            <RunFixerButton />
          </>
        }
      />
      <KeepFresh />
      {rule.ok && rule.enabled && rule.capReached && (
        <p className="text-sm">
          {PULLS.capReached(
            rule.scheduledRunsUsed,
            rule.scheduledRunsPerDay,
            rule.nextScheduledSlotAt,
          )}
        </p>
      )}
      <Disclosure
        title={PULLS.filters}
        description={[
          result.repositories.find((repo) => repo.id === repoId)?.fullName ??
            PULLS.anyRepository,
          PULLS.openedBy[openedBy ?? "any"],
        ].join(" · ")}
        defaultOpen={Boolean(repoId || openedBy)}
      >
        <form
          action={paths.pullRequests()}
          className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto] md:flex md:flex-wrap"
        >
          {needsYou && (
            <input type="hidden" name={NEEDS.name} value={NEEDS.you} />
          )}
          {hideMerged && (
            <input
              type="hidden"
              name={COMPLETED.name}
              value={COMPLETED.hidden}
            />
          )}
          <Select
            key={`repo-${repoId ?? ""}`}
            name="repo"
            aria-label={PULLS.repository}
            defaultValue={repoId ?? ""}
            className={SELECT}
          >
            <option value="">{PULLS.anyRepository}</option>
            {result.repositories.map((repo) => (
              <option key={repo.id} value={repo.id}>
                {repo.fullName}
              </option>
            ))}
          </Select>
          <Select
            key={`by-${openedBy ?? ""}`}
            name="by"
            aria-label={PULLS.openedByLabel}
            defaultValue={openedBy ?? ""}
            className={SELECT}
          >
            <option value="">{PULLS.openedBy.any}</option>
            {shape.openedBy.unwrap().options.map((key) => (
              <option key={key} value={key}>
                {PULLS.openedBy[key]}
              </option>
            ))}
          </Select>
          <Button type="submit" variant="outline" className={TARGET}>
            {PULLS.filter}
          </Button>
        </form>
      </Disclosure>

      <PullNotices
        unreadable={unreadable}
        notReadYet={notReadYet}
        truncated={result.truncated}
      />

      {cards.length > 0 ? (
        <WorkCards cards={cards} />
      ) : (
        empty && <EmptyState title={empty} />
      )}

      {merges.length > 0 && (
        <PullRunList
          runs={merges.flatMap((run) => {
            const view = views.get(run.id)?.state
            return view ? [{ ...run, view }] : []
          })}
          title={MERGE.recent}
        />
      )}

      {(page > 1 || total > PER_PAGE) && (
        <nav className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-muted-foreground">
            {cards.length > 0 &&
              PULLS.showing(from + 1, from + cards.length, total)}
          </p>
          <span className="flex gap-2">
            {page > 1 && (
              <ButtonLink
                href={href(page - 1)}
                variant="outline"
                className={TARGET}
              >
                {PULLS.previous}
              </ButtonLink>
            )}
            {from + PER_PAGE < total && (
              <ButtonLink
                href={href(page + 1)}
                variant="outline"
                className={TARGET}
              >
                {PULLS.next}
              </ButtonLink>
            )}
          </span>
        </nav>
      )}
    </>
  )
}
