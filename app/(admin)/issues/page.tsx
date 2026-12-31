import { Button, ButtonLink } from "@kaperkunde/ui/button"
import { Input, Select } from "@kaperkunde/ui/input"

import { ExportButton } from "@/components/issues/export-button"
import { WorkCards } from "@/components/cards/work-card"
import { Findings } from "@/components/fix/findings"
import { NoOrganization } from "@/components/issues/parts"
import { ReviewControls } from "@/components/review/review-controls"
import { ReviewRefresh } from "@/components/review/review-refresh"
import { TARGET } from "@/components/review/target"
import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"
import { listUnfiledChanges } from "@/lib/core/actions/fix"
import {
  getReviewSchedule,
  getRules,
  listIssues,
} from "@/lib/core/actions/review"
import { issueCards, issueCardsForYou } from "@/lib/core/cards/read"
import { VERDICT_KINDS } from "@/lib/core/contracts/verdict"
import { decisionLabel } from "@/lib/core/issues/labels"
import { STATES } from "@/lib/core/state/types"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { Severity } from "@/lib/generated/prisma/enums"
import { runQuery } from "@/lib/server/action"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { FINDING } from "@/lib/strings/findings"
import { STATE } from "@/lib/strings/state"
import { QUEUE, TRIAGE, UI } from "@/lib/strings/review"
import { requestCopy } from "@/lib/strings/trust"

type Params = Record<string, string | string[] | undefined>

/** The filters in the address, keeping only what is valid. */
function filterFrom(params: Params) {
  const { shape } = listIssues.input
  return {
    status: params.state === "all" ? ("all" as const) : undefined,
    state: shape.state.safeParse(params.state || undefined).data,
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
  const org = await currentOrg(await requireAdmin())
  const [result, rules, waiting, schedule, unfiled] = await Promise.all([
    runQuery(listIssues, { ...filter, page }),
    runQuery(getRules, {}),
    org ? issueCardsForYou(getDb(), org.id) : null,
    runQuery(getReviewSchedule, {}),
    runQuery(listUnfiledChanges, {}),
  ])
  if (!result.ok || !rules.ok || !waiting || !schedule.ok || !unfiled.ok) {
    return (
      <>
        <PageHeader title={UI.issues} />
        <NoOrganization />
      </>
    )
  }

  // What needs a person is worked through on top, unless a search is under
  // way. The filter for it shows nothing else.
  const onlyWaiting = filter.state === "needs_you"
  const plain =
    page === 1 &&
    Object.entries(filter).every(
      ([key, value]) =>
        value === undefined || (key === "state" && value === "needs_you"),
    )
  const onTop = new Set(plain ? waiting.cards.map(({ href }) => href) : [])
  const rows = result.issues.filter(
    (issue) => !onTop.has(paths.issue(issue.number)),
  )
  const cards =
    org && !(plain && onlyWaiting)
      ? await issueCards(
          getDb(),
          org.id,
          rows.map(({ number }) => number),
        )
      : []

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
        soon={rows.some(({ state }) => state.reason === "writing")}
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
      {plain && waiting.total > 0 && (
        <section className="flex flex-col gap-2">
          <h2>{QUEUE.count(waiting.total)}</h2>
          {waiting.cards.length < waiting.total && (
            <p className="text-muted-foreground text-sm">
              {QUEUE.shown(waiting.cards.length, waiting.total)}
            </p>
          )}
          <WorkCards cards={waiting.cards} />
        </section>
      )}
      {plain && (
        <Findings
          title={FINDING.leftBehind}
          hint={FINDING.leftBehindHint}
          findings={unfiled.findings}
          leftBehind
        />
      )}
      {!plain && waiting.total > 0 && (
        <ButtonLink
          href={`${paths.issues()}?state=needs_you`}
          variant="secondary"
          className={`${TARGET} self-start`}
        >
          {UI.waitingChip(waiting.total)}
        </ButtonLink>
      )}
      {plain && onlyWaiting ? (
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
            {select(
              "state",
              UI.columns.status,
              typeof params.state === "string" ? params.state : "",
              [
                ["", UI.notDone],
                ...STATES.map((state): [string, string] => [
                  state,
                  STATE[state],
                ]),
                ["all", UI.anyState],
              ],
            )}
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

          {onTop.size > 0 && rows.length > 0 && <h2>{UI.otherIssues}</h2>}
          {cards.length > 0 && <WorkCards cards={cards} />}
          {result.issues.length === 0 && (
            <EmptyState title={result.total ? UI.noMatches : UI.noIssues} />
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
