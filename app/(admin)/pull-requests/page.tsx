import { Button, ButtonLink } from "@kaperkunde/ui/button"
import { Select } from "@kaperkunde/ui/input"

import { NoOrganization } from "@/components/issues/parts"
import { PullCards } from "@/components/pulls/pull-cards"
import { PullNotices } from "@/components/pulls/pull-notices"
import { RunFixerButton } from "@/components/pulls/run-fixer-button"
import { TARGET } from "@/components/review/target"
import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"
import { listPullRequests } from "@/lib/core/actions/pulls"
import { paths } from "@/lib/core/urls"
import { runQuery } from "@/lib/server/action"
import { PULLS } from "@/lib/strings/pulls"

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
  const page = Math.min(Math.max(Math.trunc(Number(params.page)) || 1, 1), 200)
  const result = await runQuery(listPullRequests, {
    repoId,
    openedBy,
    offset: (page - 1) * PER_PAGE,
    limit: PER_PAGE,
  })
  if (!result.ok) {
    return (
      <>
        <PageHeader title={PULLS.title} />
        <NoOrganization />
      </>
    )
  }
  const { pullRequests, total, unreadable, notReadYet } = result
  const from = (page - 1) * PER_PAGE

  const href = (to: number) => {
    const query = new URLSearchParams({
      ...(repoId ? { repo: repoId } : {}),
      ...(openedBy ? { by: openedBy } : {}),
      page: String(to),
    })
    return `${paths.pullRequests()}?${query}`
  }
  // "No open pull requests" is only said when every repository was read.
  const empty = !result.repositories.length
    ? PULLS.noRepos
    : repoId || openedBy
      ? PULLS.noneMatch
      : unreadable.length || notReadYet.length
        ? null
        : PULLS.none

  return (
    <>
      <PageHeader
        title={PULLS.title}
        description={PULLS.openCount(total)}
        actions={<RunFixerButton />}
      />
      <form
        action={paths.pullRequests()}
        className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto] md:flex md:flex-wrap"
      >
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

      <PullNotices
        unreadable={unreadable}
        notReadYet={notReadYet}
        truncated={result.truncated}
      />

      {pullRequests.length > 0 ? (
        <PullCards pulls={pullRequests} />
      ) : (
        empty && <EmptyState title={empty} />
      )}

      {(page > 1 || total > PER_PAGE) && (
        <nav className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-muted-foreground">
            {pullRequests.length > 0 &&
              PULLS.showing(from + 1, from + pullRequests.length, total)}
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
