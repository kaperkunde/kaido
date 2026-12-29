import { Button, ButtonLink } from "@kaperkunde/ui/button"
import { Disclosure } from "@kaperkunde/ui/disclosure"
import { Select } from "@kaperkunde/ui/input"
import { Field } from "@kaperkunde/ui/label"

import { LIVE } from "@/lib/core/apps/live"
import {
  ReembedNotice,
  ReporterButtons,
} from "@/components/intake/reporter-buttons"
import { CardList } from "@/components/shared/card-list"
import { EmptyState } from "@/components/shared/empty-state"
import { PageHeader } from "@/components/shared/page-header"
import { Pill } from "@/components/shared/pill"
import { RelativeTime } from "@/components/shared/relative-time"
import { TrustChip } from "@/components/shared/trust-chip"
import {
  getEmbeddingsStatus,
  listReporters,
  REPORTER_PAGE_SIZE,
  type ReporterView,
} from "@/lib/core/actions/intake"
import { FLOOD_COPIES_PER_DAY, SPAM_VERDICTS } from "@/lib/core/reporters/flood"
import { paths } from "@/lib/core/urls"
import { getDb } from "@/lib/db"
import { runQuery } from "@/lib/server/action"
import { currentOrg, requireAdmin } from "@/lib/server/session"
import { reporters as words } from "@/lib/strings/intake"

const TRUST_OPTIONS = {
  verified_email: "Verified email",
  unverified_email: "Unverified email",
  anonymous: "Anonymous",
  forge_account: "GitHub or Forgejo account",
} as const

type Trust = keyof typeof TRUST_OPTIONS

const one = (value: string | string[] | undefined) =>
  (Array.isArray(value) ? value[0] : value) || undefined

/** What to call a reporter: ids made from an address hash are shortened. */
function name(reporter: ReporterView): string {
  const { externalId, forgeLogin, email } = reporter
  if (forgeLogin) return `@${forgeLogin}`
  if (externalId.startsWith("anon:")) {
    return `${words.anonymous} · ${externalId.slice(5, 11)}`
  }
  if (externalId.startsWith("email:")) return email ?? externalId.slice(6)
  return externalId
}

export default async function ReportersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const admin = await requireAdmin()
  const org = await currentOrg(admin)
  const params = await searchParams
  const app = one(params.app)
  const trust = one(params.trust)
  const show = one(params.show)
  const page = Math.max(1, Math.floor(Number(one(params.page)) || 1))
  const filters = {
    app,
    trust: trust && trust in TRUST_OPTIONS ? (trust as Trust) : undefined,
    show:
      show === "flagged" || show === "blocked"
        ? (show as "flagged" | "blocked")
        : ("all" as const),
    page,
  }

  const [apps, result, embeddings] = await Promise.all([
    org
      ? getDb().app.findMany({
          where: { ...LIVE, orgId: org.id },
          orderBy: { name: "asc" },
          select: { slug: true, name: true },
        })
      : [],
    runQuery(listReporters, filters),
    runQuery(getEmbeddingsStatus, {}),
  ])
  const rows = result.ok ? result.reporters : []
  const total = result.ok ? result.total : 0
  const stale = embeddings.ok
    ? embeddings.staleReports + embeddings.staleIssues
    : 0
  const filtered = Boolean(app || filters.trust || filters.show !== "all")
  const pageHref = (to: number) => {
    const query = new URLSearchParams()
    if (app) query.set("app", app)
    if (filters.trust) query.set("trust", filters.trust)
    if (filters.show !== "all") query.set("show", filters.show)
    query.set("page", String(to))
    return `${paths.reporters()}?${query}`
  }

  return (
    <>
      <PageHeader title={words.title} description={words.description} />
      <div className="flex flex-col gap-4">
        {stale > 0 && <ReembedNotice count={stale} />}
        <form
          method="get"
          action={paths.reporters()}
          className="flex flex-col gap-3 md:flex-row md:items-end"
        >
          <Field label={words.app} htmlFor="app">
            <Select id="app" name="app" defaultValue={app ?? ""}>
              <option value="">{words.allApps}</option>
              {apps.map((item) => (
                <option key={item.slug} value={item.slug}>
                  {item.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={words.trust} htmlFor="trust">
            <Select id="trust" name="trust" defaultValue={filters.trust ?? ""}>
              <option value="">{words.anyTrust}</option>
              {Object.entries(TRUST_OPTIONS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={words.show} htmlFor="show">
            <Select id="show" name="show" defaultValue={filters.show}>
              <option value="all">{words.showAll}</option>
              <option value="flagged">{words.showFlagged}</option>
              <option value="blocked">{words.showBlocked}</option>
            </Select>
          </Field>
          <Button
            type="submit"
            variant="outline"
            className="min-h-11 md:min-h-8"
          >
            {words.apply}
          </Button>
        </form>

        <CardList
          rows={rows}
          rowKey={(row) => row.id}
          empty={
            <EmptyState
              title={filtered ? words.emptyFiltered : words.emptyTitle}
            />
          }
          columns={[
            {
              header: words.reporter,
              cell: (row) => (
                <span className="flex min-w-0 flex-col break-all">
                  <span>{name(row)}</span>
                  <span className="text-muted-foreground text-xs font-normal">
                    {[row.email, row.app.name].filter(Boolean).join(" · ")}
                  </span>
                </span>
              ),
            },
            {
              header: words.trust,
              cell: (row) => <TrustChip trust={row.trust} />,
            },
            { header: words.reports, cell: (row) => row.reports },
            {
              header: words.spam,
              cell: (row) =>
                row.spam > 0 ? words.spamOf(row.spam, row.reports) : row.spam,
            },
            {
              header: words.lastSeen,
              cell: (row) => <RelativeTime date={row.lastSeenAt} />,
            },
            {
              header: words.status,
              cell: (row) => (
                <span className="flex flex-wrap items-center gap-2">
                  {row.blocked && <Pill tone="danger">{words.blocked}</Pill>}
                  {row.flagged && <Pill tone="warning">{words.flagged}</Pill>}
                  <ReporterButtons
                    id={row.id}
                    blocked={row.blocked}
                    flagged={row.flagged}
                  />
                </span>
              ),
            },
          ]}
        />

        {total > REPORTER_PAGE_SIZE && (
          <nav className="flex items-center gap-3">
            {page > 1 && (
              <ButtonLink href={pageHref(page - 1)} variant="outline">
                {words.previous}
              </ButtonLink>
            )}
            <span className="text-muted-foreground">
              {words.showing(rows.length, total)}
            </span>
            {page * REPORTER_PAGE_SIZE < total && (
              <ButtonLink href={pageHref(page + 1)} variant="outline">
                {words.next}
              </ButtonLink>
            )}
          </nav>
        )}

        <Disclosure title={words.floodTitle}>
          <p className="text-muted-foreground">
            {words.flood(SPAM_VERDICTS, FLOOD_COPIES_PER_DAY)}
          </p>
        </Disclosure>
      </div>
    </>
  )
}
