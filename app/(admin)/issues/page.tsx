import { Button, ButtonLink } from "@kaperkunde/ui/button"
import { Input, Select } from "@kaperkunde/ui/input"

import { PermissionsAsked } from "@/components/fix/permissions-asked"
import { ToolsAsked } from "@/components/pcp/tools-asked"
import { ExportButton } from "@/components/issues/export-button"
import { NoOrganization, VerdictPill } from "@/components/issues/parts"
import { landingsOf } from "@/components/review/landings"
import { ReviewControls } from "@/components/review/review-controls"
import {
  ReviewProgress,
  ReviewRefresh,
} from "@/components/review/review-progress"
import { TARGET } from "@/components/review/target"
import { TriageQueue } from "@/components/review/triage-queue"
import { CardList } from "@/components/shared/card-list"
import { ChannelChip } from "@/components/shared/channel-chip"
import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"
import { SeverityBadge } from "@/components/shared/severity-badge"
import { StatusBadge } from "@/components/shared/status-badge"
import { getFixSetup } from "@/lib/core/actions/fix"
import {
  getReviewSchedule,
  getRules,
  listIssues,
  listReviewQueue,
} from "@/lib/core/actions/review"
import { VERDICT_KINDS } from "@/lib/core/contracts/verdict"
import { decisionLabel } from "@/lib/core/issues/labels"
import { paths } from "@/lib/core/urls"
import { Severity } from "@/lib/generated/prisma/enums"
import { runQuery } from "@/lib/server/action"
import { TRIAGE, UI } from "@/lib/strings/review"
import { requestCopy } from "@/lib/strings/trust"

type Params = Record<string, string | string[] | undefined>

/** The filters in the address, keeping only what is valid. */
function filterFrom(params: Params) {
  const { shape } = listIssues.input
  return {
    status: shape.status.safeParse(params.status || undefined).data,
    verdict: shape.verdict.safeParse(params.verdict || undefined).data,
    channel: shape.channel.safeParse(params.channel || undefined).data,
    app: shape.app.safeParse(params.app || undefined).data,
    severity: shape.severity.safeParse(params.severity || undefined).data,
    maybeDuplicate: params.maybe === "1" || undefined,
    search: shape.search.safeParse(params.q || undefined).data,
  }
}

const SELECT = "min-h-11 md:min-h-9 md:w-auto"

export default async function IssuesPage({
  searchParams,
}: {
  searchParams: Promise<Params>
}) {
  const params = await searchParams
  const filter = filterFrom(params)
  const page = Math.min(Math.max(Number(params.page) || 1, 1), 10_000)
  const [result, rules, queue, setup, schedule] = await Promise.all([
    runQuery(listIssues, { ...filter, page }),
    runQuery(getRules, {}),
    runQuery(listReviewQueue, {}),
    runQuery(getFixSetup, {}),
    runQuery(getReviewSchedule, {}),
  ])
  if (!result.ok || !rules.ok || !queue.ok || !setup.ok || !schedule.ok) {
    return (
      <>
        <PageHeader title={UI.issues} />
        <NoOrganization />
      </>
    )
  }

  // What waits is worked through on top, unless a search is under way. The
  // "waiting for you" filter shows nothing else.
  const onlyWaiting = filter.status === "waiting_review"
  const triaging =
    page === 1 &&
    Object.entries(filter).every(
      ([key, value]) =>
        value === undefined ||
        (key === "status" && (value === "waiting_review" || value === "open")),
    )
  const rows = triaging
    ? result.issues.filter((issue) => issue.status !== "waiting_review")
    : result.issues
  const repos = landingsOf(setup)

  const more = [
    filter.verdict,
    filter.channel,
    filter.app,
    filter.severity,
    filter.maybeDuplicate,
  ].filter(Boolean).length

  const href = (change: Record<string, string>) => {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries({ ...params, ...change })) {
      if (typeof value === "string" && value) query.set(key, value)
    }
    return `${paths.issues()}?${query}`
  }

  const select = (
    name: string,
    label: string,
    value: string,
    options: [string, string][],
  ) => (
    <Select
      name={name}
      aria-label={label}
      defaultValue={value}
      className={SELECT}
    >
      {options.map(([key, text]) => (
        <option key={key} value={key}>
          {text}
        </option>
      ))}
    </Select>
  )

  return (
    <>
      <ReviewRefresh
        reviews={rows.map((row) => row.review)}
        soon={queue.preparing.length > 0}
      />
      <PageHeader
        title={UI.issues}
        description={`${UI.allApps} · ${UI.total(result.total, result.open)}`}
        actions={
          <>
            <ButtonLink href={paths.newIssue()} className={TARGET}>
              {requestCopy.button}
            </ButtonLink>
            <ExportButton filter={filter} />
          </>
        }
      />
      <ReviewControls schedule={schedule} />
      {triaging && <PermissionsAsked />}
      {triaging && <ToolsAsked />}
      {triaging && (
        <TriageQueue
          items={queue.items}
          preparing={queue.preparing}
          total={queue.total}
          repos={repos}
        />
      )}
      {!triaging && result.waiting > 0 && (
        <ButtonLink
          href={`${paths.issues()}?status=waiting_review`}
          variant="secondary"
          className={`${TARGET} self-start`}
        >
          {UI.waitingChip(result.waiting)}
        </ButtonLink>
      )}
      {triaging && onlyWaiting ? (
        <ButtonLink
          href={paths.issues()}
          variant="link"
          className={`${TARGET} self-start`}
        >
          {UI.allIssues}
        </ButtonLink>
      ) : (
        <>
          <form
            action={paths.issues()}
            className="grid grid-cols-2 gap-2 md:flex md:flex-wrap"
          >
            {select("status", "Status", filter.status ?? "open", [
              ["open", "Status: open"],
              ["all", "Status: all"],
              ["new", "New"],
              ["waiting_review", "Waiting for you"],
              ["waiting_reporter", "Waiting for reporter"],
              ["fix_running", "Fix running"],
              ["closed", "Closed"],
            ])}
            <Input
              name="q"
              type="search"
              aria-label={UI.search}
              placeholder={UI.search}
              defaultValue={filter.search}
              className={`${SELECT} md:w-56`}
            />
            <Button type="submit" variant="outline" className={TARGET}>
              {UI.filter}
            </Button>
            {/* A closed <details> still submits what it holds. */}
            <details className="col-span-2 md:w-full" open={more > 0}>
              <summary className="text-primary flex min-h-11 cursor-pointer items-center text-sm font-medium md:min-h-8">
                {UI.moreFilters(more)}
              </summary>
              <div className="grid grid-cols-2 gap-2 pt-1 md:flex md:flex-wrap">
                {select("verdict", UI.verdict, filter.verdict ?? "any", [
                  ["any", UI.anyVerdict],
                  ["none", UI.notDecided],
                  ...VERDICT_KINDS.map((kind): [string, string] => [
                    kind,
                    decisionLabel({ kind }),
                  ]),
                ])}
                {select(
                  "channel",
                  UI.columns.channel,
                  filter.channel ?? "any",
                  [
                    ["any", "Channel: any"],
                    ["api", "API"],
                    ["forge", "GitHub or Forgejo"],
                    ["portal", "Portal"],
                    ["admin", "Admin"],
                    ["monitor", "Outage"],
                    ["fixer", "Fixer"],
                  ],
                )}
                {select("app", "App", filter.app ?? "", [
                  ["", "App: all"],
                  ...rules.apps.map((app): [string, string] => [
                    app.slug,
                    app.name,
                  ]),
                  // An archived app is not listed, but its issues can be.
                  ...(filter.app &&
                  !rules.apps.some((app) => app.slug === filter.app)
                    ? [[filter.app, filter.app] as [string, string]]
                    : []),
                ])}
                {select("severity", TRIAGE.severity, filter.severity ?? "", [
                  ["", TRIAGE.anySeverity],
                  ...Object.values(Severity).map((value): [string, string] => [
                    value,
                    TRIAGE.severities[value],
                  ]),
                ])}
                {select(
                  "maybe",
                  "Possible duplicate",
                  filter.maybeDuplicate ? "1" : "",
                  [
                    ["", "Possible duplicates: any"],
                    ["1", "Possible duplicates only"],
                  ],
                )}
              </div>
            </details>
          </form>

          {triaging &&
            queue.total + queue.preparing.length > 0 &&
            rows.length > 0 && <h2>{UI.otherIssues}</h2>}
          {(rows.length > 0 || result.issues.length === 0) && (
            <CardList
              rows={rows}
              rowKey={(row) => String(row.number)}
              href={(row) => paths.issue(row.number)}
              empty={
                <EmptyState title={result.total ? UI.noMatches : UI.noIssues} />
              }
              columns={[
                {
                  header: UI.columns.issue,
                  cell: (row) => (
                    <span className="break-words">
                      #{row.number} {row.title}{" "}
                      <SeverityBadge severity={row.severity} />
                      <span className="text-muted-foreground block text-xs font-normal">
                        {row.appName} · {UI.reports(row.reports)},{" "}
                        {UI.watchers(row.watchers)}
                      </span>
                    </span>
                  ),
                },
                {
                  header: UI.columns.channel,
                  cell: (row) => (
                    <span className="flex flex-wrap gap-1">
                      {row.channels.map((channel) => (
                        <ChannelChip
                          key={channel}
                          channel={channel}
                          provider={row.provider ?? undefined}
                        />
                      ))}
                    </span>
                  ),
                },
                {
                  header: UI.columns.status,
                  cell: (row) => (
                    <span className="flex flex-wrap items-center gap-2">
                      <StatusBadge
                        status={row.status}
                        maybeDuplicateOf={row.maybeDuplicateOf}
                      />
                      {row.review && (
                        <ReviewProgress
                          number={row.number}
                          review={row.review}
                        />
                      )}
                    </span>
                  ),
                },
                {
                  header: UI.columns.verdict,
                  cell: (row) => <VerdictPill verdict={row.verdict} />,
                },
              ]}
            />
          )}

          <nav className="flex items-center justify-between gap-2">
            <p className="text-muted-foreground">
              {UI.showing(rows.length, result.matching)}
            </p>
            <span className="flex gap-2">
              {result.page > 1 && (
                <ButtonLink
                  href={href({ page: String(result.page - 1) })}
                  variant="outline"
                  className={TARGET}
                >
                  {UI.newer}
                </ButtonLink>
              )}
              {result.page < result.pages && (
                <ButtonLink
                  href={href({ page: String(result.page + 1) })}
                  variant="outline"
                  className={TARGET}
                >
                  {UI.older}
                </ButtonLink>
              )}
            </span>
          </nav>
        </>
      )}
    </>
  )
}
